// 走行の画面の「自動校正」：始める前の確かめ、進みぐあい、結果。運転の記録をファイルにする。手順と計算は autocal.js・identify.js
import { Talk, listRuns, fetchRun, thin, toCsv, isSim, SLOW_COLS } from "./record.js";
import { autocal, undo, summarize, STAGES, ESTOP_S } from "./autocal.js";
import { outlook } from "./outlook.js";

// view：drive.js の今の値と操作（view.run は実行中の手順。始めと終わりにここで書き換える）
export function createAutoView(view) {
  const { q, on, text, st, api, S, beat, schedule, paint, toCart } = view;

  const talk = new Talk((c) => { note(`> ${c}`); api.send(c); });
  let trace = [], auto = null, stages = STAGES.map(() => "");              // やり取りの控え、終わった結果、段階ごとの印
  const note = (l) => { if (!/^> INV (STATUS|REC|SENS)|^< (OK INV state|OK INV SENS|OK INV REC|REC |PRM |EVT BRIDGE RSSI|\[)/.test(l)) trace.push(`${(performance.now() / 1000).toFixed(3)} ${l}`); if (trace.length > 2000) trace.splice(0, 500); };
  const values = () => Object.fromEntries(Object.entries(view.P).map(([k, p]) => [k, p.v]));
  // 実機では、非常停止スイッチが効くことと、人がそばにいることを、毎回押して確かめる
  const pressed = () => view.dev.sim === "1" || (+view.dev.estop_s >= 0 && +view.dev.estop_s <= ESTOP_S);
  function paintAuto() {
    const old = view.dev.estop_s === undefined, sim = view.dev.sim === "1", ago = +view.dev.estop_s;
    text(".d-aready", !st() || view.wrong ? "" : old ? "地上のプログラムが古いため使えません。書き込み直してください" : sim ? "模擬走行なので、非常停止の確認はいらない"
      : pressed() ? `● 非常停止を確認しました（${ago.toFixed(0)} 秒前。${ESTOP_S / 60} 分以内に始める）` : "■ 先に、非常停止スイッチを 1 回押して戻す");
    q(".d-aready").classList.toggle("ok", !old && pressed());
    q(".d-acal").disabled = old || !!view.run || view.wrong || !["OFF"].includes(st()) || !pressed();
    const done = !!auto && !view.run;
    q(".d-ares").hidden = !done;
    for (const s of [".d-akeep", ".d-aundo"]) q(s).disabled = !["OFF", "FAULT"].includes(st());
    q(".d-steps").hidden = !stages.some(Boolean);
  }
  const mark = () => q(".d-steps").replaceChildren(...STAGES.map(([, name], i) => { const e = document.createElement("li"); e.className = stages[i]; e.textContent = `${{ done: "✔", now: "▶", ng: "✖" }[stages[i]] || "・"} ${name}`; return e; }));
  on(".d-acal", async () => {
    if (view.run) return;
    const sim = view.dev.sim === "1";
    if (!confirm(sim ? "模擬走行で、自動校正を始めます。出力の信号も本当に出ます。\nゲートドライバー・インバーターを外してありますか？"
      : "自動校正を始めます。台車が自動で何度も往復します。\n両端のストッパー、配線、台車の位置を確かめましたか？")) return;
    view.armed = true;
    const me = (view.run = { err: "", cancel: false, auto: true });
    auto = null; trace = []; stages = STAGES.map(() => ""); mark();
    beat(); schedule(); paint();
    try {
      auto = await autocal({ talk, params: values, mass: S.mass / 1000, place: S.place, sim, wire: api.wireless(), cancelled: () => me.cancel || !view.active,
        onStage: (i, f, t) => { stages = STAGES.map((_, k) => (k < i ? "done" : k === i ? "now" : "")); mark(); text(".d-amsg", t); } });
      stages.fill("done");
      view.unsaved = true;
      text(".d-amsg", `${auto.seconds.toFixed(0)} 秒で終わりました`);
      showAuto();
    } catch (e) {
      stages = stages.map((s) => (s === "now" ? "ng" : s));
      const t = `${e.message}${e.stage ? `（${e.stage}で中止。設定は元に戻しました）` : ""}`;
      text(".d-amsg", t);
      if (view.active) api.toast(t, true);
    }
    mark();
    view.run = null;
    if (view.active) { api.send("INV GET"); toCart("HALL GET"); paint(); }
  });
  function showAuto() {
    const s = summarize(auto), m = s.measured, o = outlook({ ...s, sim: view.dev.sim === "1" }), rows = Object.entries(s.changed);
    q(".d-atable tbody").replaceChildren(...rows.map(([k, [a, b]]) => { const tr = document.createElement("tr"); for (const v of [k, a, b]) { const td = document.createElement("td"); td.textContent = v; tr.append(td); } return tr; }));
    text(".d-ameas", `測った値：逆起電力 ${m.KE} V/(m/s)、素子で減る電圧 ${m.V_DROP} V、摩擦 ${m.friction_N} N、引っかかり 最大 ${m.cogging_max_N} N。止まる位置のずれ ${s.verify.err_mm} mm、行きすぎ ${s.verify.over_mm} mm。`
      + `今の上限で出せる力は ${s.limits.force_N} N で、このレールの最高は約 ${(o.rail.top * 3.6).toFixed(1)} km/h の見込み（KE と V_DROP は、安全のため測った値の 8 割にする）`);
    q(".d-anotes").replaceChildren(...s.notes.map((t) => { const li = document.createElement("li"); li.textContent = t; return li; }));
  }
  on(".d-akeep", () => api.send("INV SAVE"));
  on(".d-aundo", async () => {
    try { await undo(talk, auto); auto = null; stages.fill(""); mark(); text(".d-amsg", "校正の前の設定に戻しました"); api.send("INV GET"); } catch (e) { api.toast(e.message, true); }
    paint();
  });
  // 記録を 1 つのファイルにする。PC では node tools/bench.mjs import <ファイル> で runs/ に入る
  function saveFile(summary, records) {
    const d = new Date(), p = (n) => String(n).padStart(2, "0"), name = `maglev_${summary.kind}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.json`;
    const body = { summary: { ...summary, date: d.toISOString().slice(0, 19) + "Z", sim: isSim(records), from: "app" }, records: records.map((r) => ({ name: r.name, why: r.why, lost: r.lost, fast: toCsv(r.step === 1 ? thin(r.fast, 5) : r.fast), slow: toCsv(r.slow, SLOW_COLS) })), log: trace };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(body)], { type: "application/json" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  on(".d-afile", () => saveFile(summarize(auto), auto.records));
  on(".d-lastrun", async () => {
    if (view.run || !["OFF", "FAULT"].includes(st())) return api.toast("止めてから押してください", true);
    try {
      const l = await listRuns(talk), last = l.runs.at(-1);
      if (!last) return api.toast("記録が残っていません（ボードの電源を入れ直すと消えます）", true);
      api.toast("記録を読んでいます…");
      const r = await fetchRun(talk, last, { step: 5, chunk: api.wireless() ? 140 : 400 });
      r.name = "run";
      saveFile({ kind: "fetch", ver: l.ver, params: values() }, [r]);
    } catch (e) { api.toast(e.message, true); }
  });

  return { talk, note, paint: paintAuto };
}
