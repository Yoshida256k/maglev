// 実機の試験を、PC（と AI エージェント）から行う道具。使う前に docs/実機試験の進め方_AI向け.md を読むこと
//   node tools/bench.mjs status                         今の状態と、残っている運転の一覧（動かさない）
//   node tools/bench.mjs calibrate --mass 298 --place 330   自動校正。結果は runs/ に残る
//   node tools/bench.mjs run --to 600 --back 3 [--acc 1.5 --speed 1.0]   決めた往復をして、記録を残す（設定は終わると元に戻す）
//   node tools/bench.mjs fetch [--id 5]                  直前（か、その番号）の運転の記録を残す。動かさない。異常で止まったときに使う
//   node tools/bench.mjs reset                          異常（FAULT）を解除する。理由を調べ、直してから使う
//   node tools/bench.mjs analyze runs/<名前>              残した記録から、特性を計算し直す（ボードはいらない）
//   node tools/bench.mjs outlook [runs/<名前>]             30 km/h に何が足りないか（ボードはいらない）
//   node tools/bench.mjs import <アプリで保存した .json>    アプリの記録を runs/ に入れる
//   共通：--name 名前、--note "ひとこと"、--dry（runs/ に残さない）
//   --sim：模擬走行（インバーターとコイルを外して使う）。--truth "KE 重さ 摩擦 減る電圧 引っかかりの倍率"、--offset 磁石の取り付けのずれ [°]、--vdrop 始める前の V_DROP
//   --save：校正の結果を、ボードのフラッシュに保存する（付けなければ、電源を切ると元に戻る）
// 実機では、人がそばにいて、非常停止スイッチを 2 分以内に 1 回押して戻していないと、動かさない
import { readFile, writeFile, mkdir, appendFile } from "fs/promises";
import { existsSync } from "fs";
import { gzipSync, gunzipSync } from "zlib";
import path from "path";
import { connect, simOn, simOff, clear, TRUTH, js, ROOT } from "./session.mjs";

const { kv, listRuns, fetchRun, thin, toCsv, fromCsv, isSim, SLOW_COLS } = await js("record.js");
const { identify, limits } = await js("identify.js");
const { autocal, summarize, ESTOP_S, RESULT } = await js("autocal.js");
const { outlook, outlookText } = await js("outlook.js");

const argv = process.argv.slice(2), cmd = argv[0], opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; }, has = (k) => argv.includes(`--${k}`);
const RUNS = path.join(ROOT, "runs"), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = (s) => { console.error(`\n中止：${s}`); process.exitCode = 1; };
const free = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !(i && all[i - 1].startsWith("--") && !["--sim", "--dry", "--save"].includes(all[i - 1])));

// ---------------- 記録を残す ----------------
const stamp = (d = new Date()) => { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
async function keep(summary, records, log) {
  if (records.length) summary = { ...summary, sim: isSim(records) };
  const dir = path.join(RUNS, `${stamp()}_${summary.sim ? "模擬_" : ""}${(summary.name || summary.kind).replace(/[^\w\u3040-\u30ff\u4e00-\u9fff-]/g, "")}`);
  await mkdir(dir, { recursive: true });
  const files = [];
  for (const [i, r] of records.entries()) {
    const n = r.name || `run${i + 1}`;
    await writeFile(path.join(dir, `${n}_5ms.csv.gz`), gzipSync(toCsv(r.step === 1 ? thin(r.fast, 5) : r.fast), { level: 9 }));
    if (r.step === 1) await writeFile(path.join(dir, `${n}_raw_1ms.csv.gz`), gzipSync(toCsv(r.fast), { level: 9 }));   // Git に入れない（.gitignore）
    await writeFile(path.join(dir, `${n}_sensors.csv`), toCsv(r.slow, SLOW_COLS));
    files.push({ name: n, why: r.why, seconds: +(r.fast.t.at(-1) ?? 0).toFixed(2), lost: r.lost });
  }
  await writeFile(path.join(dir, "summary.json"), JSON.stringify({ ...summary, records: files }, null, 1) + "\n");
  await writeFile(path.join(dir, "log.txt"), log.join("\n") + "\n");
  const rel = path.relative(ROOT, dir).replaceAll("\\", "/"), m = summary.measured;
  const row = `| [${path.basename(dir)}](${encodeURI(path.basename(dir))}/summary.json) | ${summary.sim ? "模擬" : "**実機**"} | ${summary.kind} | ${m ? `KE ${m.KE}、摩擦 ${m.friction_N} N、減る電圧 ${m.V_DROP} V` : files.map((f) => f.why).join("・")} | ${(summary.note || (summary.notes || []).join("。") || "–").replaceAll("|", "／")} |\n`;
  await appendFile(path.join(RUNS, "README.md"), row);
  console.log(`\n記録を残しました：${rel}`);
  return dir;
}
async function load(dir) {
  const summary = JSON.parse(await readFile(path.join(dir, "summary.json"), "utf8")), records = [];
  for (const r of summary.records) records.push({ ...r, fast: fromCsv(gunzipSync(await readFile(path.join(dir, `${r.name}_5ms.csv.gz`))).toString()) });
  return { summary, records };
}

const info = (io, kind) => ({ kind, name: opt("name", ""), note: opt("note", ""), date: new Date().toISOString().slice(0, 19) + "Z", sim: has("sim"), ...(has("sim") ? { truth: opt("truth", TRUTH), offset_deg: +opt("offset", 0) } : {}) });
// 実機では、人がいることと、非常停止が効くことを、スイッチを押してもらって確かめる
async function guard(io) {
  const s = kv(await io.talk.ask("INV STATUS", "OK INV state="));
  if (has("sim")) return s;
  if (!(+s.estop_s >= 0 && +s.estop_s <= ESTOP_S)) throw new Error("実機を動かす前に、そばにいる人が非常停止スイッチを 1 回押して戻してください（2 分以内）。人がいないときは動かせません");
  return s;
}

async function withBoard(fn) {
  const io = await connect();
  process.on("SIGINT", () => { if (io.cancelled()) process.exit(1); io.stop(); io.talk.send("INV DISABLE"); console.error("\n止めています…"); });
  try { return await fn(io); } finally { if (has("sim")) await simOff(io); await io.close(); }
}

const COMMANDS = {
  async reset() {
    await withBoard(async (io) => {
      const s = await guard(io);
      if (s.state !== "FAULT") return console.log(`異常では止まっていません（${s.state}）`);
      await clear(io);
      console.log(`解除しました（理由は ${s.fault}）`);
    });
  },

  async status() {
    await withBoard(async (io) => {
      const s = kv(await io.talk.ask("INV STATUS", "OK INV state=")), l = await listRuns(io.talk);
      console.log(`状態 ${s.state}（異常 ${s.fault}）、模擬 ${s.sim}、位置 ${s.pos === "1" ? `${s.x} mm` : "なし"}、無線の古さ ${s.age_ms} ms、非常停止を押してから ${s.estop_s < 0 ? "まだ" : `${s.estop_s} 秒`}\n版 ${l.ver}`);
      const P = io.params();
      console.log("設定 " + ["VDC", "R_COIL", "L_COIL", "M_ABS", "I_COIL_MAX", ...RESULT].map((k) => `${k}=${P[k]}`).join(" "));
      for (const r of l.runs) console.log(`  運転 ${r.id}：${(r.n / 1000).toFixed(1)} 秒、${r.ago_s.toFixed(0)} 秒前、${r.why}${r.lost ? `（始めの ${(r.lost / 1000).toFixed(0)} 秒は消えた）` : ""}`);
    });
  },

  async calibrate() {
    await withBoard(async (io) => {
      await guard(io);
      if (has("sim")) await simOn(io, opt("truth", TRUTH), +opt("offset", 0));
      if (opt("vdrop")) { await io.talk.ask(`INV SET V_DROP ${opt("vdrop")}`, "OK INV SET"); await io.reload(); }
      let shown = "";
      const at = Date.now(), head = info(io, "autocal"), before = { ...io.params() };
      const onStage = (i, f, text) => { const s = `${i} ${text}`; if (s !== shown) console.log(`${((Date.now() - at) / 1000).toFixed(0).padStart(4)} 秒  ${text}`); shown = s; };
      try {
        const r = await autocal({ talk: io.talk, params: io.params, mass: +opt("mass", has("sim") ? opt("truth", TRUTH).split(" ")[1] * 1000 : NaN) / 1000, place: +opt("place", has("sim") ? 330 : NaN), sim: has("sim"), wire: false, onStage, cancelled: io.cancelled });
        const s = summarize(r, head), m = s.measured;
        console.log(`\n${s.seconds} 秒で終わりました`);
        console.log(`  逆起電力 ${m.KE} ± ${m.KE_sd} V/(m/s)　減る電圧 ${m.V_DROP} ± ${m.V_DROP_sd} V　摩擦 ${m.friction_N} ± ${m.friction_sd} N　速さに比例する抵抗 ${m.drag_N_per_mps} ± ${m.drag_sd}　引っかかり 最大 ${m.cogging_max_N} N　読みのゆがみ 最大 ${m.hall_bend_mm} mm`);
        console.log(`  電気角のずれ ${m.angle_shift_deg}°　式との差 ${m.fit_rms_mm} mm　出せる力 ${s.limits.force_N} N（${s.limits.current_A} A、${s.limits.by} で頭打ち）→ 加速 ${s.limits.acc_mps2} m/s²`);
        console.log("  設定 " + Object.entries(s.changed).map(([k, [a, b]]) => `${k} ${a} → ${b}`).join("、"));
        console.log(`  確かめ：止まる位置のずれ ${s.verify.err_mm} mm、行きすぎ ${s.verify.over_mm} mm（見込み ${s.verify.expect_over_mm}）、最高 ${(s.verify.vmax_mps * 3.6).toFixed(1)} km/h（見込み ${(s.verify.expect_vmax_mps * 3.6).toFixed(1)}）`);
        for (const n of s.notes) console.log(`  ※ ${n}`);
        if (has("save") && !has("sim")) console.log("  保存：" + await io.talk.ask("INV SAVE", /^(OK INV SAVE|ERR INV)/));
        else if (has("sim")) for (const k of RESULT) if (r.after[k] !== before[k] || k === "V_DROP") await io.talk.ask(`INV SET ${k} ${k === "V_DROP" && opt("vdrop") ? 0 : before[k]}`, /^(OK INV SET|ERR)/);   // 模擬の値を、ボードに残さない
        if (!has("dry")) await keep(s, r.records, io.log);
        if (has("json")) console.log(JSON.stringify(s));
      } catch (e) {
        die(e.message + (e.stage ? `（${e.stage}）` : ""));
        if (has("sim") && opt("vdrop")) await io.talk.ask("INV SET V_DROP 0", /^(OK INV SET|ERR)/);
        if (!has("dry") && e.records?.length) await keep({ ...head, error: e.message, stage: e.stage, params: before }, e.records, io.log);
      }
    });
  },

  async run() {
    await withBoard(async (io) => {
      await guard(io);
      const { talk } = io, before = { ...io.params() }, ask = async (c, re = /^(OK INV|ERR INV)/) => { const r = await talk.ask(`INV ${c}`, re); if (r.startsWith("ERR")) throw new Error(r); return kv(r); };
      const until = async (w, ms = 30000) => { for (const t = Date.now(); ;) { const s = await ask("STATUS"); if (w.includes(s.state)) return s; if (s.state === "FAULT") return s; if (Date.now() - t > ms) throw new Error(`${w} になりません`); await sleep(80); } };
      const change = { ACC_MAX: opt("acc"), V_GOTO: opt("speed") };
      let why = "";
      try {
        for (const [k, v] of Object.entries(change)) if (v !== undefined) await ask(`SET ${k} ${v}`);
        await ask("ENABLE"); await until(["IDLE"], 3000);
        await ask(`GOTO ${opt("to")}${opt("back") ? ` BACK ${opt("back")}` : ""}`);
        const s = await until(["OFF"], 120000);
        why = s.state === "FAULT" ? s.fault : "";
      } catch (e) { why = e.message; }
      talk.send("INV DISABLE");
      await until(["OFF"], 8000).catch(() => {});
      await sleep(1100);
      for (const [k, v] of Object.entries(change)) if (v !== undefined) await ask(`SET ${k} ${before[k]}`).catch(() => {});
      const l = await listRuns(talk), r = await fetchRun(talk, l.runs.at(-1));
      r.name = "run";
      if (why) die(why);
      else console.log("終わりました");
      if (!has("dry")) await keep({ ...info(io, "run"), ver: l.ver, command: `GOTO ${opt("to")} BACK ${opt("back", 0)}`, error: why || undefined, params: { ...before, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined).map(([k, v]) => [k, +v])) } }, [r], io.log);
    });
  },

  async fetch() {
    await withBoard(async (io) => {
      const l = await listRuns(io.talk), run = opt("id") ? l.runs.find((r) => r.id === +opt("id")) : l.runs.at(-1);
      if (!run) return die("記録が残っていません（電源を切るか再起動すると消えます）");
      const r = await fetchRun(io.talk, run);
      r.name = "run";
      console.log(`運転 ${run.id}：${r.fast.n} 件、${run.why}`);
      if (!has("dry")) await keep({ ...info(io, "fetch"), ver: l.ver, params: io.params() }, [r], io.log);
    });
  },

  async analyze() {
    const { summary, records } = await load(path.resolve(free[0])), P = summary.params, mass = +opt("mass", (summary.input?.mass_kg ?? NaN) * 1000) / 1000;
    if (!(mass > 0)) return die("--mass <g> で、台車の重さを入れてください");
    const use = records.filter((r) => /^(force|run|verify)/.test(r.name)).map((r) => r.fast);
    const q = await identify(use, { vdc: P.VDC, r: +opt("r", P.R_COIL), mass, cart: P.L_CART_MM, cog: 229, pll: true });
    if (!q) return die("位置に合わせて走った記録が足りません（2 秒以上）");
    const f = (v, s) => `${v.toFixed(3)} ± ${s.toFixed(3)}`, l = limits(q, P);
    console.log(`逆起電力 ${f(q.ke, q.sd.ke)} V/(m/s)、減る電圧 ${f(q.drop, q.sd.drop)} V、摩擦 ${f(q.fric, q.sd.fric)} N、速さに比例する抵抗 ${f(q.drag, q.sd.drag)} N/(m/s)、引っかかり 最大 ${q.cogMax.toFixed(2)} N、読みのゆがみ 最大 ${q.bend.toFixed(2)} mm\n式との差 ${q.rms.toFixed(2)} mm（${q.seconds.toFixed(0)} 秒分）、出せる力 ${l.force.toFixed(2)} N（${l.current.toFixed(2)} A）`);
  },

  async outlook() {
    let m = null;
    if (free[0]) m = JSON.parse(await readFile(path.join(path.resolve(free[0]), "summary.json"), "utf8"));
    console.log(outlookText(outlook(m)));
  },

  async import() {
    const d = JSON.parse(await readFile(path.resolve(free[0]), "utf8"));
    await keep(d.summary, d.records.map((r) => ({ ...r, step: 5, fast: fromCsv(r.fast), slow: fromCsv(r.slow) })), d.log);
  },
};

if (!COMMANDS[cmd]) { console.log((await readFile(new URL(import.meta.url), "utf8")).split("\nimport ")[0].replace(/^\/\/ ?/gm, "")); process.exit(cmd ? 1 : 0); }
if (!existsSync(RUNS)) await mkdir(RUNS);
await COMMANDS[cmd]().catch((e) => die(e.message));
process.exit(process.exitCode ?? 0);
