// 走行の画面：地上の ESP32-S3（firmware/s3/）をつないだときに、オシロの画面の代わりに出す。
// ボード側: firmware/s3/src/ground/inverter.cpp（INV ... コマンド）。HTML は markup.js、設定は params.js、自動校正の表示は autoview.js、言葉は drivetext.js、
// コース図は course.js と field.js（磁界）、センサーの値は sensors.js、小さいグラフは trend.js、脱調の見込みは slip.js
import { $, $$, kv } from "../util.js";
import { createCourse } from "./course.js";
import { forecast, RAIL_CART, RING_CART } from "./slip.js";
import { coilCount, coilCurrent, createSpin, MT_PER_A } from "./field.js";
import { createSensors } from "./sensors.js";
import { createTrend } from "./trend.js";
import { MARKUP } from "./markup.js";
import { createParams } from "./params.js";
import { createAutoView } from "./autoview.js";
import { STATES, FAULTS, BOARDS, errorText, cartErrorText, forecastText } from "./drivetext.js";

const STORE_KEY = "fgen-drive-v1";
const DEFAULT = { speed: 5, dir: "FWD", target: 1500, way: "", mode: "open", place: 330, mTarget: 500, mSpeed: 1, mM: 0.1, trips: 0, back: 0, wave: 76, f: 10, m: 0.1, accel: 50, deg: 0, dcM: 0.1, dcSec: 20, sens: true, mass: 300 };
const POLL_MS = 250, POLL_FAST_MS = 100, POLL_BUSY_MS = 40;
const BEAT_MS = 100;             // 地上への合図。LINK_TIMEOUT（0.5 秒）途切れると、地上が減速して止める
const SENS_MS = 300;             // センサーの値を聞く間隔（台車は 0.1 秒ごとに送ってくる）
const SENS_OLD_MS = 1000;        // これより古いセンサーの値は、グラフに描かない
const STALE_MS = 1000;           // これより長く返事がなければ「応答なし」
const NO_REPLY_MS = 2500;        // つないでからこの時間、状態が返らなければ別のボードとみなす
const PREDICT_MS = 300;          // コース図の台車を、最後の返事からこの時間までは速度で進めて描く
const DRIVING = ["RUN", "DC", "SYNC", "GOTO", "MOVE"];   // グラフに「開始」の印を付ける状態
const MOVING = ["PRECHARGE", "RUN", "DC", "SYNC", "GOTO", "MOVE", "STOPPING", "RAMPDOWN"];

export function createDrive(root, api) {
  // api: { send(cmd), connected(), toast(msg, err) }
  let S = { ...DEFAULT }, busNow = [];          // busNow：母線の電流の、最近の値（合わせ込みに使う）
  try { S = { ...S, ...JSON.parse(localStorage.getItem(STORE_KEY) || "{}") }; } catch {}
  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch {} };

  let dev = {}, devAt = 0, openAt = 0;         // 最後の "OK INV state=..." と、受け取った時刻
  let noGround = false;                        // Bluetooth で、通信用のボードと地上の線が切れている
  let wrong = "";                              // 地上ではないボードをつないだときの名前
  let H = {}, hAt = 0, hallWait = 0;           // 台車のホールセンサーの命令への返事（"CART OK HALL ..."）
  let sens = null, sensAt = 0, sensAsked = 0;  // 台車のセンサーの今の値（"OK INV SENS ..."）
  let cur = { amp: 0, lag: 0, over: false };   // コイルの電流（計算値）
  let look = "color";                          // 磁界の見せ方。磁力線（lines）は、選んだときだけ。覚えないので、開くたびにカラーから
  let simReal = null;                          // 模擬の台車に渡したコイルの値。その後で設定を変えても、模擬の台車のほうは変わらない
  let foreKey = "", foreTimer = 0;             // 脱調の見込みを計算した条件
  let P = {};                                  // パラメータ: 名前 → { v, def, min, max, unit }
  let armed = false;                           // この接続で、出力を入れる確認をしたか
  let run = null;                              // 実行中の手順（start()）
  let unsaved = false, stoppedHidden = false;
  let pollTimer = 0, beatTimer = 0, sensTimer = 0, askedAt = 0, raf = 0, active = false;

  root.innerHTML = MARKUP;

  const q = (s) => $(s, root);
  const on = (s, f) => $$(s, root).forEach((e) => e.addEventListener("click", () => f(e)));
  const text = (s, t) => { const e = q(s); if (e.textContent !== t) e.textContent = t; };
  const pill = (s, t, cls) => { text(s, t); q(s).className = `pill ${cls} ${s.slice(1)}`; };
  const seg = (s, v) => $$(`${s} button`, root).forEach((b) => b.classList.toggle("sel", b.dataset.v === v));
  const spin = createSpin(), sensors = createSensors(q(".d-sens")), trend = createTrend(q(".d-trend"), S, save);
  const course = createCourse(q(".d-course"), q(".d-field"), (mm) => {
    if (line()) mm = Math.min(Math.max(mm, Math.ceil(lo())), Math.floor(hi()));
    S[line() && S.mode === "open" ? "mTarget" : "target"] = mm;
    q(".d-target").value = S.target;
    q('[data-k="mTarget"]').value = S.mTarget;
    save(); paint();
  });
  // 直線のレール：先頭が動いてよい範囲。センサーなしでは、引き寄せる先がずれる分せまい（course.h と同じ）
  const line = () => val("COURSE", 0) === 1;
  const spare = () => val("END_MM", 30) + (S.mode === "open" ? val("TAU_MM", 57) : 0);
  const lo = () => val("L_CART_MM", 228) + spare(), hi = () => val("L_RAIL_MM", 687) - spare();
  const val = (name, def) => (P[name] ? P[name].v : def);
  const st = () => dev.state || "";
  const vMaxKmh = () => Math.floor(val("V_MAX", 8.34) * 36 + 1e-6) / 10;

  // 分けたファイル（params.js・autoview.js）に見せる、今の値と操作
  const view = {
    q, on, text, val, st, api, S, schedule, paint, beat: () => beat(), toCart: (c) => toCart(c),
    get dev() { return dev; }, get P() { return P; }, get wrong() { return wrong; }, get active() { return active; },
    get bus() { return busNow; }, set bus(v) { busNow = v; },
    get run() { return run; }, set run(v) { run = v; }, set armed(v) { armed = v; }, set unsaved(v) { unsaved = v; },
  };
  const params = createParams(view), auto = createAutoView(view);

  // ---------------- 台車の状態 ----------------
  function cartProblem() {
    if (+dev.age_ms > val("RADIO_TIMEOUT", 20)) return "台車から無線が届いていません。台車の電源を確かめてください";
    if (dev.pos !== "1") return `台車が位置を測れていません${line() ? "。ホールセンサーを校正して「使う」にし、「位置合わせ」をしてください" : ""}（モーターなしで試すときは、「試験」の模擬走行）`;
    return "";
  }

  // ---------------- 動かす手順 ----------------
  // 出力が OFF なら入れてから、cmd を送って want の状態になるのを待つ。途中で止める・異常・エラーがあればやめる
  async function start(cmd, want, useDir, ask = "") {
    if (run) return;
    if (st() === "FAULT") return api.toast("異常で止まっています。先に「解除」を押してください", true);
    if (!st() || wrong) return api.toast("地上のボードから返事がありません", true);
    if (ask && !confirm(ask)) return;
    if (!armed && !confirm(dev.sim === "1"
      ? "模擬走行を始めます。出力の信号も本当に出ます。\nゲートドライバー・インバーターを外してありますか？"
      : "出力を入れます。台車が動きます。\n配線・母線電圧・非常停止スイッチを確かめ、コースから手を離しましたか？")) return;
    armed = true;
    const me = (run = { err: "", cancel: false });
    const step = async (c, ok, ms = 1000) => {
      api.send(c);
      for (const t0 = performance.now(); ;) {
        await new Promise((r) => setTimeout(r, 15));
        if (me.cancel) throw "";
        if (me.err) throw me.err;
        if (st() === "FAULT") throw "";                      // 理由は上に出る
        if (ok()) return;
        if (performance.now() - t0 > ms) throw "地上のボードが指示どおりに動きませんでした";
      }
    };
    schedule();
    paint();
    let enabled = false;
    try {
      if (useDir && dev.dir !== S.dir) await step(`INV DIR ${S.dir}`, () => dev.dir === S.dir);
      beat();                                                // 出力を入れる前に、必ず見張りを始める
      if (st() === "OFF") { enabled = true; await step("INV ENABLE", () => st() === "IDLE"); }
      await step(cmd, () => st() === want);
    } catch (e) {
      if (enabled && !me.cancel && st() !== "FAULT") api.send("INV DISABLE");   // 出力を入れたままにしない
      if (e) api.toast(String(e), true);
    }
    run = null;
    paint();
  }

  function stop() {
    if (run) run.cancel = true;
    api.send("INV DISABLE");
  }

  function go() {
    const p = cartProblem();
    if (p) return api.toast(p, true);
    start(`INV SPEED ${S.speed}`, "SYNC", true);
  }
  // 走行中に速度を変えたら、すぐ送る（加速は ACC_MAX で抑えられる）
  let speedTimer = 0;
  function setSpeed(v) {
    if (!isFinite(v)) v = S.speed;
    S.speed = Math.min(Math.max(Math.round(v * 10) / 10, 0.5), vMaxKmh());
    q(".d-speed").value = S.speed;
    save();
    clearTimeout(speedTimer);
    if (st() === "SYNC") speedTimer = setTimeout(() => st() === "SYNC" && !run && api.send(`INV SPEED ${S.speed}`), 200);
  }

  // ---------------- 操作 ----------------
  q(".d-estop").addEventListener("click", () => { if (run) run.cancel = true; api.send("INV ESTOP"); });
  on(".d-reset", () => api.send("INV RESET"));
  on(".d-stop", stop);
  on(".d-go", go);
  on(".d-step", (b) => setSpeed(S.speed + 0.5 * b.dataset.d));
  q(".d-speed").addEventListener("change", (e) => setSpeed(parseFloat(e.target.value)));
  on(".d-dir button", (b) => { S.dir = b.dataset.v; save(); paint(); });
  on(".d-way button", (b) => { S.way = b.dataset.v; save(); paint(); });
  q(".d-target").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value), len = line() ? val("L_RAIL_MM", 687) : val("L_TRACK_MM", 3000);
    if (isFinite(v)) S.target = Math.min(Math.max(v, 0), len - 1);
    e.target.value = S.target;
    save(); paint();
  });
  on(".d-move", () => {
    const p = cartProblem();
    if (p) return api.toast(p, true);
    if (line() && (S.target < lo() - 0.05 || S.target > hi() + 0.05)) return api.toast(`目標は ${Math.ceil(lo())}〜${Math.floor(hi())} mm で入れてください`, true);
    start(`INV GOTO ${S.target} ${line() ? (S.back ? `BACK ${S.back}` : "") : S.way}`.trim(), "GOTO", false);
  });
  on(".d-mv", () => {
    if (dev.est !== "1") return api.toast("先に「位置合わせ」で、台車を置いた位置を入れてください", true);
    if (S.mTarget < lo() - 0.05 || S.mTarget > hi() + 0.05) return api.toast(`目標は ${Math.ceil(lo())}〜${Math.floor(hi())} mm で入れてください`, true);
    start(`INV MOVE ${S.mTarget} ${S.mSpeed} ${S.mM}${S.trips ? ` ${S.trips}` : ""}`, "MOVE", false);
  });
  on(".d-set-here", () => api.send(`INV PLACE ${S.place}`));
  const setLook = (v) => { look = v; seg(".d-look", v); root.classList.toggle("look-lines", v === "lines"); };
  on(".d-look button", (b) => { setLook(b.dataset.v); drawCourse(); });
  setLook(look);
  on(".d-mode button", (b) => { S.mode = b.dataset.v; save(); paramsChanged(); paint(); });
  q(".d-here").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (isFinite(v)) S.place = Math.min(Math.max(v, val("L_CART_MM", 228)), val("L_RAIL_MM", 687));
    e.target.value = S.place;
    save();
  });
  q(".d-back").addEventListener("change", (e) => {
    S.back = Math.min(Math.max(Math.round(parseFloat(e.target.value)) || 0, 0), 100);
    e.target.value = S.back;
    save();
  });
  $$(".d-fields input", root).forEach((i) => {
    i.value = S[i.dataset.k];
    i.addEventListener("change", () => {
      const v = parseFloat(i.value);
      if (isFinite(v)) S[i.dataset.k] = Math.min(Math.max(v, +i.min), i.max === "" ? Infinity : +i.max);
      i.value = S[i.dataset.k];
      save(); paint();
    });
  });
  on(".d-freq", () => start(`INV RUN ${S.f} ${S.m} ${S.accel}`, "RUN", true,
    line() && st() !== "RUN" ? "周波数で回すと、台車は端で止まりません。\n台車をレールから外しましたか？" : ""));
  on(".d-dc", () => start(`INV DC ${S.deg} ${S.dcM} ${S.dcSec}`, "DC", false));
  on(".d-cal", () => api.send("INV CAL"));
  q(".d-simon").addEventListener("change", (e) => {
    const x = e.target.checked;
    armed = false;
    api.send(`INV SIM ${x ? 1 : 0}`);
    simReal = x && line() ? { tau: val("TAU_MM", 57), r: val("R_COIL", 1.07), l: val("L_COIL", 1.2) } : null;
    if (x) toCart(simReal ? `SIM RAIL ${val("L_RAIL_MM", 687)} ${simReal.tau} ${val("L_CART_MM", 228)} ${simReal.r} ${simReal.l}` : "SIM RAIL 0");
    if (x && !simReal) toCart(`SIM RING ${Math.round(val("N_SEC", 1))} ${val("R_COIL", 0.84)} ${val("L_COIL", 0.58)}`);
    if (simReal) { const c = RAIL_CART; toCart(`SIM CART ${c.ke} ${c.kg} ${c.fric} ${c.drop} ${c.cog}`); }   // 重さや推力を、試験用レールの計算値に合わせる
    toCart(`SIM ${x ? 1 : 0}`);
    if (x && line()) api.send(`INV PLACE ${S.place}`);
  });
  q(".d-simhall").addEventListener("change", (e) => toCart(`SIM HALL ${e.target.checked ? 1 : 0}`));
  $('[data-k="wave"]', root).addEventListener("change", () => toCart(`HALL WAVE ${S.wave}`));
  on(".d-hcal1", () => { hallWait = 1; toCart(`HALL WAVE ${S.wave}`); toCart("HALL CAL 1"); });
  on(".d-hcal0", () => { hallWait = 2; toCart("HALL CAL 0"); });
  on(".d-hon", () => { hallWait = 3; toCart("HALL 1"); });
  on(".d-hoff", () => toCart("HALL 0"));
  on(".d-save", () => api.send("INV SAVE"));
  on(".d-def", () => {
    if (confirm("全部のパラメータを既定の値に戻しますか？\n（保存するまで、ボードに残っている値は変わりません）")) api.send("INV DEFAULTS");
  });

  // ---------------- 無線のチャンネル ----------------
  let finding = 0;                                           // 「選び直す」を押した時刻
  on(".d-find", () => { finding = performance.now(); api.send("INV CHANNEL FIND"); });
  function onChannel(k) {
    if (!k.ch) return;
    const busy = k.busy === "1", all = ["1", "6", "11"].filter((c) => +k[`t${c}`] > 0);
    q(".d-wifi").hidden = false;
    text(".d-ch", busy ? "チャンネルを選んでいます…" : `チャンネル ${k.ch}${val("CHANNEL", 0) ? "（設定の CHANNEL で決めている）" : "（自動）"}`);
    q(".d-chnote").hidden = !all.length;
    text(".d-chnote", `選んだときの待ち時間：${all.map((c) => `${c} は ${(k[`t${c}`] / 1000).toFixed(2)} ms`).join("、")}（短いほどすいている）`);
    if (finding && !busy) {
      if (performance.now() - finding < 5000) api.toast(`チャンネル ${k.ch} を選びました`);
      finding = 0;
    }
  }

  // ---------------- 台車（地上から無線で送る） ----------------
  const toCart = (cmd) => api.send(`INV CART ${cmd}`);
  const list = (v) => (v || "–").replaceAll(",", "・");
  function onCart(t) {
    if (t.startsWith("ERR SIM usage")) return api.toast("台車のプログラムが古いため、模擬の台車は実際の見込みより強めに動きます", true);
    if (t.startsWith("ERR")) {
      hallWait = 0;
      const lost = t.match(/not delivered \(SIM HALL (\d)/);
      if (lost) q(".d-simhall").checked = lost[1] === "0";   // 届かなかったので、チェックを元に戻す
      return api.toast(cartErrorText(t.replace(/^ERR (HALL |SIM )?/, "")), true);
    }
    const k = kv(t);
    if (t.startsWith("OK HALL")) {
      H = k;
      hAt = performance.now();
      if (document.activeElement !== q('[data-k="wave"]')) { S.wave = +k.wave; q('[data-k="wave"]').value = S.wave; }
      // 押したボタンの返事が来たら知らせる（先に送った HALL WAVE の返事では、まだ待つ）
      const done = hallWait === 1 && k.busy === "1" ? "校正中です。台車を「前」へゆっくり動かしてください"
        : hallWait === 2 && k.busy === "0" ? `ホールセンサーを校正しました（6 個の振れ ${list(k.h)} mV）`
        : hallWait === 3 && k.on === "1" ? "ホールセンサーを使います。「位置合わせ」をしてください" : "";
      if (done) { hallWait = 0; api.toast(done); }
    } else if (t.startsWith("OK SIM")) {
      q(".d-simhall").checked = k.hall === "1" && k.on === "1";
    } else if (t.startsWith("OK PLACE") && k.hall === "1") {
      api.toast(k.ok === "1" ? "位置を合わせました（ホールセンサーも）" : "ホールセンサーがマーカーを読めていません。高さと配線を確かめてください", k.ok !== "1");
    }
    paint();
  }

  // ---------------- 設定（一覧と入力は params.js） ----------------
  function paramsChanged() {
    params.paintShunt();
    const sec = val("L_TRACK_MM", 687) / Math.max(1, Math.round(val("N_SEC", 1)));
    const len = line() ? val("L_RAIL_MM", 687) : val("L_TRACK_MM", 3000), coils = coilCount(len, val("TAU_MM", 57));
    course.layout(line() ? { line: true, len, sec, coils, lo: lo(), hi: hi() } : { line: false, len, sec, coils });
    root.classList.toggle("line", line());
    text(".d-maptag", line() ? "タップすると目標になる" : "円をタップすると目標になる・時計回りが「前」");
    q('[data-k="mM"]').max = val("M_ABS", 0.3);
    q(".d-here").max = val("L_RAIL_MM", 687);
    q('[data-k="m"]').max = val("M_ABS", 0.3);
    q('[data-k="dcM"]').max = Math.min(0.3, val("M_ABS", 0.3));
    q(".d-speed").max = vMaxKmh();
    q(".d-target").max = line() ? val("L_RAIL_MM", 687) : val("L_TRACK_MM", 3000);
  }

  // ---------------- 受信 ----------------
  function handleLine(msg) {
    auto.talk.feed(msg);
    auto.note(`< ${msg}`);
    if (msg.startsWith("REC ") || msg.startsWith("OK INV REC")) return;
    if (run?.auto && /^(EVT INV (ARRIVED|MOVED|HOLD|END)|CART |ERR INV)/.test(msg)) return;      // 自動校正の途中の返事は、手順のほうが見る
    if (msg.startsWith("OK INV state=")) {
      const prev = st();
      dev = kv(msg);
      devAt = performance.now();
      askedAt = 0;
      cur = coilCurrent(dev, val);
      spin.sync(dev, cur.lag, devAt);
      toTrend(prev);
      if (!prev) { seg(".d-dir", S.dir); if (beats()) beat(); else api.toast("地上のプログラムが古いため、アプリの合図が途切れても止まりません。書き込み直してください", true); }
      if (MOVING.includes(st()) !== MOVING.includes(prev)) schedule();
      paint();
    } else if (msg.startsWith("OK INV SENS")) {
      sens = kv(msg);
      sensAt = performance.now();
      sensAsked = 0;
      if (+sens.age_ms < SENS_OLD_MS) {
        const imu = sens.imu === "1", v = sens.hread === "1" ? sens.v.split(",") : [], a = imu ? sens.acc.split(",") : [];
        trend.add(sensAt, { h1: v[0], h2: v[1], h3: v[2], h4: v[3], h5: v[4], h6: v[5], ax: a[0], ay: a[1], az: a[2], temp: (imu && +sens.temp) || null, cchip: +sens.chip || null });   // 温度の 0 は、起動した直後でまだ測っていない
      }
      paintSensors();
    } else if (/^(OK|EVT) INV CHANNEL ch=/.test(msg)) {
      onChannel(kv(msg));
    } else if (msg.startsWith("PRM ")) {
      params.receive(msg);
    } else if (msg === "OK INV GET") {
      params.build();
      paramsChanged();
      if (!hAt) toCart("HALL GET");
      if (P.CHANNEL) api.send("INV CHANNEL"); else q(".d-wifi").hidden = true;   // 古い地上のプログラムにはない
      paint();
    } else if (msg.startsWith("OK INV SET")) {
      unsaved = true; paramsChanged(); paint();
    } else if (msg === "OK INV DEFAULTS") {
      unsaved = true; api.send("INV GET");
    } else if (msg === "OK INV SAVE") {
      unsaved = false; api.toast("設定をボードに保存しました"); paint();
    } else if (msg.startsWith("OK INV CAL")) {
      unsaved = true;
      api.toast(`校正しました（THETA_OFFSET = ${kv(msg).THETA_OFFSET}°）。残すときは「設定」で保存してください`);
      api.send("INV GET THETA_OFFSET");
    } else if (msg.startsWith("ERR INV")) {
      const t = errorText(msg.slice(8));
      finding = 0;
      if (run) run.err = t; else api.toast(t, true);
      Object.keys(P).forEach(params.show);               // 断られた値を元に戻す
      paint();
    } else if (msg.startsWith("CART ")) {
      onCart(msg.slice(5));
    } else if (msg.startsWith("EVT BRIDGE RSSI")) {
      trend.add(performance.now(), { bt: +msg.slice(16) || null });
    } else if (msg.startsWith("EVT BRIDGE GROUND")) {
      const back = noGround;
      noGround = msg.endsWith("0");
      if (back && !noGround) { api.send("INV STATUS"); api.send("INV GET"); }   // 線がつながり直した
      paint();
    } else if (msg.startsWith("EVT INV LINK LOST")) {
      api.toast("アプリの合図が途切れたので、減速して止めました", true);
    } else if (msg.startsWith("EVT INV END")) {
      api.toast("レールの端の手前まで来たので止めました");
    } else if (msg.startsWith("EVT INV MOVED")) {
      api.toast("目標まで動かしました。台車がついてきたか確かめてください");
    } else if (msg.startsWith("EVT INV ARRIVED")) {
      api.toast(`着きました（ずれ ${Math.abs(+kv(msg).err_mm).toFixed(1)} mm）`);
    } else if (msg.startsWith("EVT INV HOLD END")) {
      api.toast("動かし終わり、出力を切りました");
    } else if (msg.startsWith("EVT INV DC TIMEOUT")) {
      api.toast("時間になったので、直流励磁を終わりました");
    } else if (msg.startsWith("OK ID MAGLEV-")) {
      wrong = BOARDS[msg.slice(13)] || "";
      paint();
    }
  }

  // グラフに、地上の値を足す。台車の位置が分からない間の速度や、動かしていない間の目標は「値なし」
  function toTrend(prev) {
    const s = st(), ok = !cartProblem(), going = ["SYNC", "GOTO", "MOVE", "STOPPING"].includes(s);
    trend.output(devAt, dev.sd === "1");
    if (prev && prev !== s) {
      if (s === "FAULT") trend.mark(devAt, "bad");
      else if (DRIVING.includes(s) && !DRIVING.includes(prev)) trend.mark(devAt, "go");
      else if (["OFF", "IDLE"].includes(s) && MOVING.includes(prev) && prev !== "PRECHARGE") trend.mark(devAt, "stop");
    }
    trend.ref({ amps: val("I_COIL_MAX", 2.5), gap: val("RADIO_TIMEOUT", 20) });
    const bus = dev.ina === "1";
    if (bus) busNow = [...busNow, +dev.ibus].slice(-8); else busNow = [];
    trend.need(["rssi", "gap_ms", "ina"].filter((n) => dev[n] === undefined));
    trend.add(devAt, {
      v: ok ? dev.v * 3.6 : null, vref: going ? dev.vref * 3.6 : null, amps: Math.abs(cur.amp), us: dev.ctrl_us, usmax: dev.ctrl_max_us,
      rssi: +dev.rssi || null, gap: +dev.gap_ms < 99999 ? dev.gap_ms : null, chip: +dev.chip_c || null, bchip: +dev.bridge_c || null,
      ibus: bus ? dev.ibus : null, ibusmax: bus ? dev.ibus_max : null, vbus: bus ? dev.vbus : null, vdc: bus ? val("VDC", 24) : null, pbus: bus ? dev.pbus : null,
    });
  }

  // ---------------- 表示 ----------------
  function paint() {
    if (!active) return;
    const now = performance.now(), state = st();
    const stale = now - (devAt || openAt) > (devAt ? STALE_MS : NO_REPLY_MS);
    const live = !!state && !wrong, off = state === "OFF" || state === "FAULT", idle = state === "OFF" || state === "IDLE";
    pill(".d-state", wrong ? "別のボード" : stale ? "応答なし" : STATES[state] || state || "確認中",
         wrong || stale || state === "FAULT" ? "bad" : MOVING.includes(state) || state === "IDLE" ? "warn" : live ? "on" : "");
    const age = +dev.age_ms, lost = !(age <= val("RADIO_TIMEOUT", 20));
    pill(".d-radio", !live ? "無線 –" : lost ? "無線 切れ" : dev.pos === "1" ? "無線 OK" : "位置なし", !live ? "" : lost ? "bad" : dev.pos === "1" ? "on" : "warn");
    q(".d-sim").hidden = dev.sim !== "1";
    text(".d-dbm", live && !stale && +dev.rssi ? `${Math.round(+dev.rssi)} dBm` : "");

    // 上の知らせ: 別のボード > 応答なし > 異常 > スイッチが押されている
    let what = "", how = "";
    if (wrong) [what, how] = [`つないだのは${wrong}です`, "いったん切断し、地上のボード（Waveshare ESP32-S3-Nano）を選び直してください"];
    else if (noGround) [what, how] = ["通信用のボードと地上のボードがつながっていません", "2 台の間の線と、地上の電源を確かめてください"];
    else if (stale && api.wireless()) [what, how] = ["地上のボードから返事がありません", "近づいてみてください。動いているときは、物理の非常停止スイッチで止めてください"];
    else if (stale) [what, how] = devAt ? ["地上のボードから返事がありません", "動いているときは、物理の非常停止スイッチで止めてください"]
      : ["地上のボードから返事がありません", "別のボードを選んだか、ファームウェア（firmware/s3 の ground）が入っていません"];
    else if (state === "FAULT") [what, how] = FAULTS[dev.fault] || [`異常で止まりました（${dev.fault}）`, ""];
    else if (dev.estop === "1") [what, how] = ["非常停止スイッチが押されています", "戻すまで動かせません"];
    q(".d-alert").hidden = !what;
    text(".d-what", what); text(".d-how", how);
    q(".d-reset").hidden = state !== "FAULT" || stale || !!wrong;

    seg(".d-dir", state === "SYNC" ? dev.dir : S.dir);
    seg(".d-way", S.way);
    $$(".d-dir button", root).forEach((b) => (b.disabled = live && !idle));
    for (const s of [".d-go", ".d-move", ".d-mv", ".d-freq", ".d-dc"]) q(s).disabled = !live || stale || !!run || state === "FAULT";
    q(".d-freq").disabled ||= !["OFF", "IDLE", "RUN", "DC"].includes(state);
    q(".d-dc").disabled ||= !["OFF", "IDLE", "DC"].includes(state);
    q(".d-mv").disabled ||= !idle;
    q(".d-cal").disabled = state !== "DC";
    root.classList.toggle("open-mode", S.mode === "open");
    seg(".d-mode", S.mode);
    q(".d-set-here").disabled = !live || !(off || state === "IDLE");
    $$(".d-mode button", root).forEach((b) => (b.disabled = MOVING.includes(state)));
    const past = { USB: "前回は、USB が切れたので止めました", LINK: "前回は、アプリの合図が途切れたので止めました" }[dev.fault] || "";
    text(".d-est", !line() || !live ? "" : S.mode === "open" ? [past, dev.est === "1" ? "" : "まだ位置を合わせていません"].filter(Boolean).join("。") : cartProblem());
    text(".d-modetext", S.mode === "open"
      ? "コイルの磁界で台車を引き寄せ、決めた距離だけ動かす。センサーはいらない。動かせる範囲は両端で少しせまい。"
      : "台車のホールセンサーの位置を見ながら走る。先に「試験」で校正する。");
    q(".d-hcal0").disabled = !live || H.busy !== "1";
    for (const s of [".d-hcal1", ".d-hon", ".d-hoff"]) q(s).disabled = !live || ["SYNC", "GOTO", "STOPPING"].includes(state);
    q(".d-simhall").disabled = !live || state !== "OFF" || dev.sim !== "1";
    q(".d-simon").checked = dev.sim === "1";
    q(".d-simon").disabled = state !== "OFF";
    q(".d-save").disabled = !live || !off;
    q(".d-def").disabled = !live || !(off || state === "IDLE");
    $$(".d-param input, .d-param select, .d-ical", root).forEach((i) => (i.disabled = !live || !(off || state === "IDLE")));
    q(".d-dirty").hidden = !unsaved;
    text(".d-run .d-hint", !live || stale || state === "FAULT" ? "" : (!line() && cartProblem()) || past);
    text(".d-info", ["RUN", "DC", "RAMPDOWN"].includes(state)
      ? `今 ${(+dev.f).toFixed(1)} Hz　m ${(+dev.m).toFixed(3)}${+dev.mtgt > +dev.mlim + 5e-4 ? `（電流の制限で ${(+dev.mlim).toFixed(3)} まで）` : ""}　電気角 ${(+dev.theta).toFixed(0)}°` : "");
    auto.paint();
    paintSensors();
    paintForecast();
    drawCourse();
  }
  function paintSensors() {
    if (!S.sens) return text(".s-age", "");
    if (active) sensors.paint({ k: sens, gone: performance.now() - sensAt, d: dev, live: !!st() && !wrong && performance.now() - devAt < STALE_MS, cur, radioMs: val("RADIO_TIMEOUT", 20), known: dev.sens_ms !== undefined, vdc: val("VDC", 24) });
  }

  // ---------------- 脱調の見込み（位置を見ない運転だけ） ----------------
  // 条件が変わったら計算し直す。出力が入っている間は計算しない（アプリの合図を遅らせないため）
  function foreInput() {
    const all = line() ? Math.ceil(val("L_RAIL_MM", 687) / (val("L_TRACK_MM", 687) / Math.round(val("N_SEC", 1))) - 1e-6) : Math.round(val("N_SEC", 1));
    const on = val("RELAY", 0) && line() ? Math.min(2, all) : all;    // まとまりは直列なので、抵抗とインダクタンスは使う数の分。周波数で回すときは、リレーがあっても全部使う
    const c = {
      rampM: val("RAMP_M_PER_S", 0.5), tau: val("TAU_MM", 57), vdc: val("VDC", 24), r: val("R_COIL", 1.07) * on, l: val("L_COIL", 1.2) * on, vDrop: val("V_DROP", 0),
      iMax: Math.min(val("I_COIL_MAX", 2.5), val("I_INV_MAX", 10)), mAbs: val("M_ABS", 0.3), cart: val("L_CART_MM", 228),
    };
    if (!line()) return { ...c, f: S.f, ramp: S.accel, m: S.m, real: { ...RING_CART, r: RING_CART.r * on, l: RING_CART.l * on } };
    if (S.mode !== "open") return null;
    // 目標に着いた後は動く距離がなくなるので、置いた位置（それも近ければ、遠いほうの端）から動かすとして計算する
    const to = S.mTarget, from = [dev.est === "1" ? Math.round(+dev.xest) : S.place, S.place, to - lo() > hi() - to ? lo() : hi()].find((x) => Math.abs(x - to) >= 20);
    if (from === undefined) return null;                   // レールが短すぎる
    // 本当に減る電圧：V_DROP は測った値の 8 割。測る前と、模擬の台車では仮の値
    const sim = dev.sim === "1", drop = c.vDrop && !sim ? c.vDrop / 0.8 : RAIL_CART.drop;
    return { ...c, from, to, legs: S.trips ? 2 : 1, v: S.mSpeed / 3.6, acc: val("ACC_OPEN", 0.5), tPull: val("T_PULL", 1000), m: S.mM, real: { ...RAIL_CART, tau: c.tau, r: c.r, l: c.l, ...(sim && simReal), drop } };
  }
  function paintForecast() {
    const idle = !!P.ACC_OPEN && !!st() && !wrong && !run && ["OFF", "FAULT"].includes(st()), c = idle && foreInput(), key = c ? JSON.stringify(c) : "";
    if (key === foreKey) return;
    foreKey = key;                                          // 前の計算は、ここでやめになる
    clearTimeout(foreTimer);
    if (!idle) return $$(".d-fore.old", root).forEach((e) => { e.hidden = true; });   // 今の条件の見込みなら残す。計算が間に合わなかった古いものは消す
    const kind = line() ? "move" : "run", put = $$(".d-fore", root).filter((e) => e.dataset.for === kind);
    for (const e of $$(".d-fore", root)) if (!c || e.dataset.for !== kind) e.hidden = true;
    q(".d-forefor").hidden = !c || kind !== "move";
    if (!c) return;
    text(".d-forefor", `センサーなしの移動（${Math.round(c.from)} → ${c.to} mm${S.trips ? "・往復" : ""}、${S.mSpeed} km/h、強さ ${S.mM}）の見込み`);
    put.forEach((e) => e.classList.add("old"));
    foreTimer = setTimeout(() => forecast(c, (r) => {
      const [head, more] = forecastText(r, line() && !c.vDrop), b = document.createElement("b");
      b.textContent = head;
      for (const e of put) { e.replaceChildren(b.cloneNode(true), ` ${more}`); e.className = `d-fore ${r.level}`; e.hidden = false; }
    }, () => key !== foreKey || !active), 200);
  }

  // コース図と数字。動いている間は、返事の合間も速度から位置を進めて描く
  function drawCourse() {
    const now = performance.now(), track = line() ? val("L_RAIL_MM", 687) : val("L_TRACK_MM", 3000), v = +dev.v || 0, ok = !!st() && !cartProblem();
    const dt = Math.min(now - devAt, PREDICT_MS);
    const mod = (x) => (line() ? x : ((x % track) + track) % track);
    const x = mod((+dev.x || 0) + (ok ? v * dt : 0));                              // m/s × ms = mm
    const open = line() && S.mode === "open", est = open && dev.est === "1", ve = st() === "MOVE" ? +dev.vref || 0 : 0;
    const moving = (ok && Math.abs(v) > 0.002) || ve !== 0;
    text(".d-v", ok ? Math.abs(v * 3.6).toFixed(1) : "–");
    text(".d-x", ok ? x.toFixed(0) : est ? `約 ${(+dev.xest).toFixed(0)}` : "–");
    const going = st() === "GOTO";
    const through = val("RELAY", 0) ? ~parseInt(dev.relay || "0", 16) & 0xffff : 0xffff;   // 電流が通るまとまり（relay は、リレーで飛ばしているほう）
    course.draw({
      x, len: val("L_CART_MM", 228), ok,
      on: dev.sd === "1" ? through : 0,
      target: going ? mod(+dev.xtgt) : open ? S.mTarget : S.target,
      est: est ? +dev.xest + ve * dt : null,
      mid: ok ? `${+dev.lap < 0 ? "−" : ""}${Math.abs(+dev.lap)} 周` : "位置なし",
      sub: moving ? (v > 0 ? "前へ" : "後へ") : `1 周 ${track} mm`,
    });
    const i = Math.abs(cur.amp), live = now - devAt < STALE_MS;
    course.drawCoils({ amp: live ? cur.amp / val("I_COIL_MAX", 2.5) : 0, deg: spin.at(now), on: through, lines: look === "lines" });
    text(".d-power", !live || !i ? "コイルに電流は流れていない" : `コイルの電流 ${i.toFixed(1)} A${cur.over ? " 以下" : ""}` +
      `${line() ? `・真上で約 ${(i * MT_PER_A).toFixed(1)} mT` : ""}（計算値）${spin.rate < 1 ? `　図は ${(1 / spin.rate).toFixed(0)} 分の 1 の速さ` : ""}`);
    cancelAnimationFrame(raf);
    if (active && dt < PREDICT_MS && (moving || (i && spin.moving(now)))) raf = requestAnimationFrame(drawCourse);
  }

  // ---------------- 状態の問い合わせ ----------------
  function schedule() {
    clearTimeout(pollTimer);
    if (!active) return;
    pollTimer = setTimeout(() => {
      // 返事を待っている間は重ねて送らない（1 秒返らなければ、もう一度きく）
      if (!wrong && (!askedAt || performance.now() - askedAt > STALE_MS)) { askedAt = performance.now(); api.send("INV STATUS"); }
      if (!devAt || performance.now() - devAt > STALE_MS) paint();
      schedule();
    }, run ? POLL_BUSY_MS : MOVING.includes(st()) ? POLL_FAST_MS : POLL_MS);
  }

  // センサーの値の問い合わせ。「センサーと状態」を開いているか、グラフに出している間だけ
  function askSensors() {
    const now = performance.now();
    if (!(S.sens || trend.sensors()) || wrong || dev.sens_ms === undefined || document.hidden || (sensAsked && now - sensAsked < STALE_MS)) return paintSensors();
    sensAsked = now;
    api.send("INV SENS");
  }

  // 合図。画面が固まったら途切れるように、画面と同じスレッドから送る（Web Worker にしない）
  const beats = () => dev.link !== undefined && !wrong;   // 古いファームウェアは合図を知らない
  const beat = () => { if (beats()) api.send("INV BEAT"); };

  // 画面が隠れたら止める（見ていないところで走り続けないように）
  document.addEventListener("visibilitychange", () => {
    if (!active) return;
    if (document.visibilityState === "hidden") {
      if (run || MOVING.includes(st())) { stop(); stoppedHidden = true; }
    } else if (stoppedHidden) {
      stoppedHidden = false;
      api.toast("画面が隠れたので止めました");
    }
  });

  function onConnect() {
    dev = {}; P = {}; devAt = askedAt = 0; wrong = ""; noGround = false; armed = unsaved = stoppedHidden = false; run = null;
    openAt = performance.now();
    active = true;
    root.hidden = false;
    q(".d-params").replaceChildren();
    api.send("");                    // ボードに残っている書きかけの行を終わらせる
    api.send("ID");
    api.send("INV STATUS");
    api.send("INV GET");
    H = {}; hAt = hallWait = 0;
    sens = null; sensAt = sensAsked = 0; cur = { amp: 0, lag: 0, over: false };
    trend.reset(); trend.start();
    schedule();
    clearInterval(beatTimer);
    beatTimer = setInterval(beat, BEAT_MS);
    clearInterval(sensTimer);
    sensTimer = setInterval(askSensors, SENS_MS);
    paint();
  }
  function onDisconnect() {
    active = false;
    if (run) run.cancel = true;
    clearTimeout(pollTimer);
    clearInterval(beatTimer);
    clearInterval(sensTimer);
    cancelAnimationFrame(raf);
    trend.stop();
    root.hidden = true;
  }

  q(".d-sens").open = S.sens;
  q(".d-sens").addEventListener("toggle", (e) => { S.sens = e.target.open; save(); askSensors(); });
  q(".d-speed").value = S.speed;
  q(".d-target").value = S.target;
  q(".d-here").value = S.place;
  q(".d-back").value = S.back;
  return { handleLine, onConnect, onDisconnect, logHost: q(".d-log"), get active() { return active; } };
}
