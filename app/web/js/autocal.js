// 自動校正の手順（直線のレール）：ホールセンサー → 電気角 → 特性（逆起電力・摩擦など）→ 新しい値で確かめ
//   アプリ（drive.js）と、PC・AI 用の道具（tools/bench.mjs）の両方が使う。画面には触らない
//   送るのは、今ある INV の命令だけ。電流と振幅の上限、端での停止、合図の途切れ、非常停止は、地上のプログラムがいつもどおり見張る
//   変えるのは、下の「変えてよい設定」だけ。途中でやめたら元に戻す。フラッシュへの保存（INV SAVE）はしない
import { kv, listRuns, fetchRun, thin, FLAG } from "./record.js";
import { identify, propose, limits, simulateGoto } from "./identify.js";

export const STAGES = [["ready", "準備"], ["hall", "センサー"], ["angle", "電気角"], ["force", "特性"], ["verify", "確かめ"]];
export const RESULT = ["THETA_OFFSET", "KE", "V_DROP", "KP_V", "KI_V", "KP_X", "ACC_MAX"];   // 校正で決める設定
const TEMP = ["HOLD_TIMEOUT", "POS_TOL", "T_SETTLE", "T_STALL", "V_GOTO", "ACC_OPEN"];          // 校正の間だけ変える設定
const COG_MM = 229;                 // 床の磁石への引っかかりの周期 = レール 1 枚の長さ（cad/test_rail）
export const ESTOP_S = 120;         // 実機では、非常停止スイッチをこの秒数以内に押して戻してあること
const RMS_MAX = 1.5;                // 位置のずれ [mm] がこれより大きければ、式と合っていない

const FAULT_TEXT = { ESTOP: "非常停止スイッチが押されました", RADIO: "台車からの無線が途切れました", STALL: "台車が動きませんでした。引っかかりと電流（V_DROP）を確かめてください",
  WRONGWAY: "台車が逆へ動きました。電気角が合っていません", POS: "台車が位置を見失いました。センサーと磁石の距離を確かめてください", POSJUMP: "位置の読みが飛びました", OC: "過電流で止まりました", END: "台車がレールの端を越えました", CMD: "非常停止を押しました" };
class Stop extends Error {}

// ctx：{ talk（record.js の Talk）, params()（今の設定。名前 → 値）, mass [kg], place [mm], sim（模擬走行か）, wire（Bluetooth か）,
//        onStage(番号, 0〜1, 説明), cancelled() }
// 戻り値：{ before, after, plant, limits, verify, angle, hall, records, notes, seconds }
export async function autocal(ctx) {
  const { talk } = ctx, before = { ...ctx.params() }, now = { ...before }, notes = [], records = [], began = talk.now();
  let stage = 0;
  const say = (f, text = "") => ctx.onStage?.(stage, f, text);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // 状態の返事（OK INV state=）は、アプリの定期の問い合わせの返事かもしれない。断られた返事は、いつ来ても見落とさないように別に見張る
  let refused = "";
  const guard = (l) => { if (l.startsWith("ERR INV")) refused ||= l.slice(8); };
  const check = () => {
    if (ctx.cancelled?.()) throw new Stop("中止しました");
    if (refused) throw new Stop(`地上が命令を断りました（${refused}）`);
  };

  const status = async () => kv(await talk.ask("INV STATUS", "OK INV state="));
  const fail = (s) => { throw new Stop(s.fault === "LINK" ? "アプリの合図が途切れました" : FAULT_TEXT[s.fault] || `異常で止まりました（${s.fault}）`); };
  // 命令を送る。断られたら、理由をそのまま出して止める
  const cmd = async (c, ok = "OK INV state=") => {
    check();
    const r = await talk.ask(`INV ${c}`, new RegExp(`^(${ok}|ERR INV )`), 3000);
    if (r.startsWith("ERR")) throw new Stop(`地上が「${c}」を断りました（${r.slice(8)}）`);
    check();
    return kv(r);
  };
  const set = async (name, v) => { if (now[name] === v) return; await cmd(`SET ${name} ${v}`, "OK INV SET"); now[name] = v; };
  const cart = async (c, ok, ms = 3000) => {
    check();
    const r = await talk.ask(`INV CART ${c}`, new RegExp(`^(CART (${ok}|ERR)|ERR INV )`), ms);
    if (/^(CART )?ERR/.test(r)) throw new Stop(cartError(r));
    return kv(r);
  };
  const until = async (want, ms) => {          // その状態になるまで待つ
    for (const t0 = talk.now(); ;) {
      check();
      const s = await status();
      if (want.includes(s.state)) return s;
      if (s.state === "FAULT") fail(s);
      if (talk.now() - t0 > ms) throw new Stop(`${want[0]} になりませんでした（${s.state}）`);
      await wait(60);
    }
  };
  // 動かして、着くのを待つ。その間も中止と異常を見る
  const drive = async (c, done, ms) => {
    let end = null;
    const watch = talk.ask("", new RegExp(`^EVT INV (${done}|FAULT|END|LINK LOST)`), ms).then((l) => { end = l; }, (e) => { end = e; });
    await cmd(c);
    while (!end) { check(); await wait(40); }
    await watch;
    if (end instanceof Error) throw new Stop("決めた時間に着きませんでした");
    if (!end.startsWith(`EVT INV ${done}`)) fail(await status());
    return kv(end);
  };
  const idle = async () => { await cmd("STOP"); await until(["IDLE"], 5000); };
  const off = async () => { await cmd("DISABLE"); await until(["OFF"], 8000); };
  const enable = async () => { await cmd("ENABLE"); await until(["IDLE"], 2000); };
  // 今の運転の記録を読む（出力を切って、記録が終わるのを待ってから）
  const record = async (name) => {
    await off();
    await wait(1100);
    const list = await listRuns(talk), run = list.runs.at(-1);
    if (!run) throw new Stop("運転の記録が残っていません");
    const r = await fetchRun(talk, run, ctx.wire ? { step: 5, chunk: 140 } : { step: 1 });
    r.name = name;
    records.push(r);
    return r.step === 1 ? thin(r.fast, 5) : r.fast;
  };

  talk.waits.add(guard);
  try {
    // ---------------- 準備 ----------------
    say(0, "つながりと設定を確かめています");
    const s = await status();
    if (s.state === "FAULT") throw new Stop("異常で止まっています。先に「解除」を押してください");
    if (s.state !== "OFF") throw new Stop("動いています。止めてから始めてください");
    if (now.COURSE !== 1) throw new Stop("自動校正は、直線のレール（COURSE = 1）だけで使えます");
    if ((s.sim === "1") !== !!ctx.sim) throw new Stop(ctx.sim ? "模擬走行になっていません" : "模擬走行のままです。「試験」の模擬走行のチェックを外してください");
    if (!(+s.age_ms < now.RADIO_TIMEOUT)) throw new Stop("台車から無線が届いていません");
    if (!ctx.sim && !(+s.estop_s >= 0 && +s.estop_s <= ESTOP_S)) throw new Stop(`先に、非常停止スイッチを 1 回押して戻してください（${ESTOP_S / 60} 分以内）`);
    if (!(ctx.mass >= 0.05 && ctx.mass <= 2)) throw new Stop("台車の重さを、50〜2000 g で入れてください");
    if (!(ctx.place >= now.L_CART_MM && ctx.place <= now.L_RAIL_MM)) throw new Stop(`置いた位置を、${now.L_CART_MM}〜${now.L_RAIL_MM} mm で入れてください`);
    const ver = (await listRuns(talk)).ver;
    const A = now.L_CART_MM + now.END_MM + now.TAU_MM + 5, B = now.L_RAIL_MM - now.END_MM - now.TAU_MM - 5;      // センサーなしで動ける範囲
    if (B - A < COG_MM) throw new Stop("レールが短すぎて、校正できません");
    if (!now.V_DROP && !ctx.sim) notes.push("V_DROP が 0 のまま始めました。力が足りずに止まるときは、手順書の手順 6 で測って入れてください");
    if (before.KE > 0) await set("KE", 0);                           // 前の値が大きすぎると電流が上限を超えるので、測り直すまで使わない
    await set("ACC_OPEN", 0.5); await set("HOLD_TIMEOUT", 6000);

    // ---------------- 1. ホールセンサー：センサーなしで動かしながら、振れと中心を決める ----------------
    stage = 1; say(0, "台車を引き寄せています");
    await cart("HALL 0", "OK HALL");
    await cmd(`PLACE ${ctx.place}`); await wait(300);
    await enable();
    await drive(`MOVE ${A} 0.5 ${now.M_ABS}`, "MOVED", 15000);
    await idle();
    say(0.3, "「前」へゆっくり動かして、センサーを校正しています");
    await cart("HALL CAL 1", "OK HALL");
    await drive(`MOVE ${B} 0.5 ${now.M_ABS}`, "MOVED", 20000);
    const h = await cart("HALL CAL 0", "OK HALL"), waves = (B - A) / +h.wave;
    if (h.sign === "-1") throw new Stop("センサーの読みが逆に進みました。台車が「後」へ動いたなら V と W の線、「前」へ動いたならセンサーの並び（1 番が後ろ）を確かめてください");
    if (Math.abs(Math.abs(+h.moved) - waves) > 0.6) throw new Stop(`台車が磁界についてきていません（${(Math.abs(+h.moved) * h.wave).toFixed(0)} mm しか動いていない。${(B - A).toFixed(0)} mm のはず）。加速・強さ・引っかかりを確かめてください`);
    say(0.8, "位置を合わせています");
    await cart("HALL 1", "OK HALL");
    const p = await cart(`PLACE ${B}`, "OK PLACE");                    // まだ磁界で引き寄せているので、位置は磁界の位置
    if (p.ok !== "1") throw new Stop("ホールセンサーが磁石を読めていません");
    const hall = { swing: h.h.split(",").map(Number), wave: +h.wave };

    // ---------------- 2. 電気角：ゆっくり往復し、磁界と台車のずれの平均から決める ----------------
    stage = 2; say(0, "ゆっくり往復しています");
    await idle();
    await drive(`MOVE ${A} 0.3 ${now.M_ABS}`, "MOVED", 25000);
    say(0.5, "ゆっくり往復しています"); await idle();
    await drive(`MOVE ${B} 0.3 ${now.M_ABS}`, "MOVED", 25000);
    say(0.8, "記録を読んでいます");
    const slow = await record("angle"), angle = electrical(slow, now, A, B);
    if (!angle) throw new Stop("電気角を求められませんでした。台車が磁界についてきていません");
    await set("THETA_OFFSET", +(((before.THETA_OFFSET + angle.deg + 540) % 360) - 180).toFixed(1));

    // ---------------- 3. 特性：まず弱く往復して大まかに求め、その値で強く往復する ----------------
    stage = 3; say(0, "弱く往復しています");
    const lo = now.L_CART_MM + now.END_MM + 15, hi = now.L_RAIL_MM - now.END_MM - 15;
    const known = { vdc: now.VDC, r: now.R_COIL, mass: ctx.mass, cart: now.L_CART_MM, cog: COG_MM, pll: true, wave: hall.wave };
    await set("POS_TOL", 15); await set("T_SETTLE", 100); await set("T_STALL", 2500);
    await set("ACC_MAX", 0.5); await set("V_GOTO", 0.3);
    await enable();
    await drive(`GOTO ${lo}`, "ARRIVED", 20000); await idle();             // 往復（BACK）は、今の位置と目標の間なので、先に端へ寄せる
    await drive(`GOTO ${hi} BACK 2`, "ARRIVED", 40000);
    say(0.3, "大まかに計算しています");
    const first = await record("force1"), rough = await identify([first], known, { cancelled: ctx.cancelled });
    sane(rough);
    const p1 = propose(rough, { ...now, ACC_MAX: before.ACC_MAX });
    await use(p1);
    // 加速を 3 段階に。いちばん強い所でも、悪い条件で端の手前に止まれる値（propose が確かめる）
    const top = p1.ACC_MAX ?? 0.5, levels = [[0.6, 0.4], [0.8, 0.7], [1, 1]];
    if (!p1.ACC_MAX) notes.push("力の余裕が少ないため、弱い加速だけで測りました");
    for (let i = 0; i < levels.length; i++) {
      say(0.35 + 0.15 * i, `強さを変えて往復しています（${i + 1}/${levels.length}）`);
      if (i) await idle(); else { await set("ACC_MAX", +(levels[0][0] * top).toFixed(2)); await set("V_GOTO", levels[0][1]); await enable(); }
      if (i) { await set("ACC_MAX", +(levels[i][0] * top).toFixed(2)); await set("V_GOTO", levels[i][1]); }
      await drive(`GOTO ${hi} BACK 2`, "ARRIVED", 40000);
    }
    say(0.85, "計算しています");
    const second = await record("force2"), plant = await identify([first, second], known, { start: rough, cancelled: ctx.cancelled });
    sane(plant);

    // ---------------- 4. 新しい値で往復し、予想どおりに動くか ----------------
    stage = 4; say(0, "新しい値で確かめています");
    const p2 = propose(plant, { ...now, ACC_MAX: before.ACC_MAX });
    if (!p2.ACC_MAX) { p2.ACC_MAX = Math.min(before.ACC_MAX, 0.5); notes.push("推力の余裕が少ないため、加速の上限（ACC_MAX）を控えめにしました"); }
    await use(p2);
    for (const k of TEMP) if (k !== "HOLD_TIMEOUT" && k !== "T_STALL") await set(k, before[k]);
    await enable();
    const errs = [];
    for (const to of [lo, hi, lo]) { errs.push(+(await drive(`GOTO ${to}`, "ARRIVED", 20000)).err_mm); await idle(); }
    const last = await record("verify"), verify = compare(last, plant, now, errs, [lo, hi, lo]);
    if (verify.over > 15) notes.push(`目標を ${verify.over.toFixed(0)} mm 行きすぎました`);
    if (plant.drop > 2.2) notes.push(`素子で減る電圧が大きく出ました（${plant.drop.toFixed(1)} V）。重さ・抵抗・母線の電圧の入力を確かめてください`);
    for (const k of ["fric", "ke"]) if (plant.sd[k] > 0.2 * plant[k]) notes.push("誤差が大きいので、もう一度行ってください");
    for (const k of TEMP) await set(k, before[k]);
    check();
    talk.waits.delete(guard);
    say(1, "終わりました");
    return { before, after: { ...now }, plant, limits: limits(plant, now), verify, angle, hall, records, notes: [...new Set(notes)], ver, seconds: (talk.now() - began) / 1000 };
  } catch (e) {
    talk.waits.delete(guard);
    await restore();
    if (!(e instanceof Stop) && !/中止|返事が/.test(e.message)) throw e;
    const err = new Error(e.message);
    err.stage = STAGES[stage][1]; err.records = records;
    throw err;
  }

  function sane(q) {
    if (!q) throw new Stop("動いた記録が足りません");
    if (!(q.rms < RMS_MAX)) throw new Stop(`式と合いません（位置のずれ ${q.rms.toFixed(1)} mm）。引っかかり・センサー・重さの入力を確かめてください`);
    if (!(q.ke > 0.03 && q.ke < 3)) throw new Stop(`逆起電力がおかしな値です（${q.ke.toFixed(2)} V/(m/s)）。重さと抵抗の入力を確かめてください`);
  }
  async function use(p) { for (const k of RESULT) if (p[k] !== undefined) await set(k, p[k]); }
  // 出力を切り、変えた設定を元に戻す。中止・異常・通信の途切れのどれでも、できる所まで行う
  async function restore() {
    talk.send("INV DISABLE");
    for (let i = 0; i < 60; i++) {
      const s = await status().catch(() => null);
      if (s && (s.state === "OFF" || s.state === "FAULT")) break;
      await wait(100);
    }
    for (const k of Object.keys(now)) if (now[k] !== before[k]) await talk.ask(`INV SET ${k} ${before[k]}`, /^(OK INV SET|ERR INV)/, 1500).then(() => { now[k] = before[k]; }, () => {});
  }
}

// 校正の前の設定に戻す（終わった後の「元に戻す」）
export async function undo(talk, result) {
  for (const k of RESULT) if (result.after[k] !== result.before[k]) {
    const r = await talk.ask(`INV SET ${k} ${result.before[k]}`, /^(OK INV SET|ERR INV)/);
    if (r.startsWith("ERR")) throw new Error("動いている間は戻せません。止めてから押してください");
  }
}

// 磁界と台車の位置のずれ。引っかかりは 1 周期で打ち消し合い、摩擦は行きと帰りで打ち消し合う
export function electrical(f, par, A, B) {
  const mid = (A + B) / 2, a = mid - COG_MM / 2, b = mid + COG_MM / 2, sum = [0, 0], cnt = [0, 0];
  for (let i = 0; i < f.n; i++) {
    if (f.state[i] !== 7 || !(f.flags[i] & FLAG.VALID) || f.aux[i] < a || f.aux[i] > b || Math.abs(f.vref[i]) < 0.02) continue;   // 7 = MOVE
    const k = f.vref[i] > 0 ? 0 : 1;
    sum[k] += f.aux[i] - f.x[i]; cnt[k]++;
  }
  if (Math.min(...cnt) < 100) return null;
  const go = sum[0] / cnt[0], back = sum[1] / cnt[1], shift = (go + back) / 2;
  if (Math.abs(go - back) > par.TAU_MM) return null;
  return { deg: shift / (2 * par.TAU_MM) * 360, shift, lag: (go - back) / 2 };       // lag：摩擦の分だけ遅れる距離 [mm]
}

function compare(f, plant, par, errs, targets) {
  let over = 0, vmax = 0;
  for (let i = 0; i < f.n; i++) if (f.flags[i] & FLAG.SYNCED) {
    vmax = Math.max(vmax, Math.abs(f.v[i]));
    const d = f.x[i] - f.aux[i];
    if (f.aux[i] === targets[1] ? d > 0 : d < 0) over = Math.max(over, Math.abs(d));      // 向かっている先より向こう側
  }
  const sims = [simulateGoto(plant, par, targets[0], targets[1]), simulateGoto(plant, par, targets[1], targets[2])];
  return { err: Math.max(...errs.map(Math.abs)), over, vmax, expect: { over: Math.max(...sims.map((s) => s.over)), vmax: Math.max(...sims.map((s) => s.vmax)), time: sims[0].time } };
}

function cartError(r) {
  if (/not delivered|not connected/.test(r)) return "台車に命令が届きませんでした";
  if (/signal too small n=(\d)/.test(r)) return `${r.match(/n=(\d)/)[1]} 番のセンサーの信号が、ほとんど変わりませんでした。台車が動いていなければ、強さ・コイルの接続・引っかかりを、動いていれば、磁石との距離と配線を確かめてください`;
  if (/move more than one wave/.test(r)) return "台車がほとんど動きませんでした。強さ・引っかかり・コイルの接続を確かめてください";
  if (/sensors do not match/.test(r)) return "6 個のセンサーの信号がそろっていません。付ける順番・裏表・断線を確かめてください";
  return `台車からのエラー（${r.replace(/^CART |^ERR INV /, "")}）`;
}

// 結果を、ファイルや一覧に残す形にする（記録そのものは入れない）
export function summarize(r, info = {}) {
  const f = (v, d = 3) => +(+v).toFixed(d), p = r.plant, pick = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => typeof o[k] === "number"));
  return { kind: "autocal", ...info, ver: r.ver, seconds: f(r.seconds, 0), input: { mass_kg: p.known.mass, R_COIL: p.known.r, VDC: p.known.vdc },
    measured: { KE: f(p.ke), KE_sd: f(p.sd.ke), V_DROP: f(p.drop, 2), V_DROP_sd: f(p.sd.drop, 2), friction_N: f(p.fric), friction_sd: f(p.sd.fric), drag_N_per_mps: f(p.drag), drag_sd: f(p.sd.drag), cogging_max_N: f(p.cogMax),
      cogging_N: p.cog.filter((_, i) => i % 5 === 0).map((v) => f(v)), cogging_period_mm: p.cogPeriod, fit_rms_mm: f(p.rms), hall_bend_mm: f(p.bend, 2), used_s: f(p.seconds, 1), angle_shift_deg: f(r.angle.deg, 1), angle_lag_mm: f(r.angle.lag, 1), hall_swing_mV: r.hall.swing },
    limits: { current_A: f(r.limits.current, 2), force_N: f(r.limits.force), acc_mps2: f(r.limits.acc, 2), by: r.limits.by },
    changed: Object.fromEntries(RESULT.filter((k) => r.after[k] !== r.before[k]).map((k) => [k, [r.before[k], r.after[k]]])),
    verify: { err_mm: f(r.verify.err, 1), over_mm: f(r.verify.over, 1), vmax_mps: f(r.verify.vmax), expect_over_mm: f(r.verify.expect.over, 1), expect_vmax_mps: f(r.verify.expect.vmax) }, notes: r.notes, params: pick(r.after) };
}
