// 走行の画面の小さいグラフ（オシロ風の窓を 6 個）。値の移り変わりを、同じ時間軸で見比べる
//   値は drive.js が add() で渡す。届かない間は線を切り、つないで描かない。残すのは直近 5 分（固定している間は、その前の 5 分も）
//   描き直しは 0.1 秒に 1 回まで（操作の合図 INV BEAT を遅らせないため）
import { $, $$, niceCeil } from "../util.js";

const KEEP_MS = 300e3, KEEP_MAX_MS = 1200e3;
const DRAW_MS = 100;
const DIVX = 10;
export const DIVS = [1, 2, 5, 10, 30];               // 1 目盛りの秒数
const MONO = "ui-monospace, Consolas, 'Roboto Mono', monospace";
// 線の色。1 本目は黄、2 本目は青、3 本目は桃。ホールセンサーは並びの順に、暗い青から明るい青へ。どちらも、色覚によらず見分けられるか検査した組
const COLOR = ["#c39700", "#3f8ae6", "#dd5c9c"], RAMP = ["#1f5fae", "#2f7bd6", "#4f97ec", "#7db2f3", "#a9cdf8", "#d6e7fc"];
const GRID = "#3b3b3b", TEXT = "#b9bdc5", REF = "#9a9ea6", ON = "rgba(49, 209, 88, .13)";
const MARK = { go: ["#31d158", "▶"], stop: ["#d9d9d9", "■"], bad: ["#ff6a60", "▲"] };

// lines：[値の名前, 札の言葉]。zero：0 を必ず入れる。span：これより狭い範囲には拡大しない。rows：縦の目盛りの数。digits：札の小数点以下。hold：値がこの時間 [ms] 届かなければ線を切る
export const KINDS = {
  v: { name: "速度", unit: "km/h", lines: [["v", "実測"], ["vref", "目標"]], zero: true, span: 2, digits: 1 },
  amps: { name: "電流", unit: "A", lines: [["amps", "計算値"]], ref: "上限", zero: true, span: 2, digits: 2 },
  us: { name: "計算時間", unit: "µs", lines: [["us", "平均"], ["usmax", "最大"]], zero: true, span: 40, digits: 0 },
  // BT は Bluetooth（アプリと通信用のボード）。USB でつないだときは出ない
  rssi: { name: "無線の強さ", unit: "dBm", per: "dB", lines: [["rssi", "台車"], ["bt", "BT"]], span: 40, digits: 0, hold: 2500, need: "rssi" },
  gap: { name: "受信の間隔", unit: "ms", lines: [["gap", "最大"]], ref: "止める基準", zero: true, span: 20, rows: 5, digits: 1, need: "gap_ms" },
  temp: { name: "温度", unit: "℃", lines: [["cchip", "台車"], ["chip", "地上"], ["bchip", "通信用"]], span: 4, digits: 1, hold: 2500 },   // マイコン 3 個の、チップの中
  imut: { name: "IMU の温度", unit: "℃", lines: [["temp", "台車の IMU"]], span: 4, digits: 1, hold: 2500 },
  bi: { name: "母線の電流", unit: "A", lines: [["ibus", "平均"], ["ibusmax", "最大"]], zero: true, span: 1, digits: 2, need: "ina" },   // INA226 で測った値
  bv: { name: "母線の電圧", unit: "V", lines: [["vbus", "測定"], ["vdc", "設定 VDC"]], zero: true, span: 10, digits: 2, need: "ina" },
  bp: { name: "電力", unit: "W", lines: [["pbus", "母線"]], zero: true, span: 4, digits: 1, need: "ina" },
  hall: { name: "ホールセンサー", unit: "mV", lines: [1, 2, 3, 4, 5, 6].map((n) => [`h${n}`, `${n}`]), span: 400, digits: 0, hold: 2500, colors: RAMP },
  acc: { name: "加速度", unit: "g", lines: [["ax", "X"], ["ay", "Y"], ["az", "Z"]], zero: true, span: 2, digits: 2, hold: 2500 },
};
for (const [id, k] of Object.entries(KINDS)) k.id = id;
export const PICK = ["v", "amps", "us", "rssi", "gap", "temp"];

// S：{ trend（窓ごとの種類）, tdiv（1 目盛りの秒数） }。変えたら save() を呼ぶ
export function createTrend(root, S, save) {
  if (!Array.isArray(S.trend) || S.trend.length !== PICK.length || S.trend.some((k) => !KINDS[k])) S.trend = [...PICK];
  if (!DIVS.includes(S.tdiv)) S.tdiv = 5;
  root.innerHTML = `
    <div class="t-bar">
      <label class="t-time">時間 <select class="t-div" aria-label="横 1 目盛りの秒数">${DIVS.map((d) => `<option value="${d}">${d} s/div</option>`).join("")}</select></label>
      <button class="btn t-hold" aria-pressed="false">表示を固定</button>
      <span class="t-at" role="status"></span>
      <span class="t-key"><i class="t-on"></i>出力 ON　<b class="t-go">▶</b>開始　<b>■</b>停止　<b class="t-bad">▲</b>異常</span>
    </div>
    <div class="t-grid">${PICK.map((_, i) => `
      <div class="t-win" data-i="${i}">
        <div class="t-head"><select class="t-kind" aria-label="グラフ ${i + 1} の種類">${Object.entries(KINDS).map(([k, d]) => `<option value="${k}">${d.name}</option>`).join("")}</select><span class="t-now"></span></div>
        <canvas tabindex="0" role="button"></canvas>
      </div>`).join("")}</div>`;
  const grid = $(".t-grid", root), wins = $$(".t-win", root).map((e) => ({ e, cv: $("canvas", e), now: $(".t-now", e), kind: "", vals: [] }));
  const data = new Map();                 // 値の名前 → { t: [], y: [] }。y の NaN は「値がない」
  let marks = [], ons = [];               // 印 { t, type }、出力が入っていた間 [始まり, 終わり]
  let refs = {}, missing = new Set(), big = -1, heldAt = 0, cursor = null, timer = 0, lastDraw = 0;

  const text = (e, t) => { if (e.textContent !== t) e.textContent = t; };
  const end = () => heldAt || performance.now();
  const span = () => S.tdiv * DIVX * 1000;

  // ---------------- 値をためる ----------------
  function add(t, values) {
    const from = Math.max(Math.min(t, heldAt || t) - KEEP_MS, t - KEEP_MAX_MS);
    for (const [name, v] of Object.entries(values)) {
      let d = data.get(name);
      if (!d) data.set(name, (d = { t: [], y: [] }));
      d.t.push(t);
      d.y.push(v === null || v === undefined || v === "" ? NaN : +v);
      if (d.t.length > 500 && d.t[250] < from) { d.t.splice(0, 250); d.y.splice(0, 250); }
    }
  }
  // 出力が入っているか。続いていれば、最後の区間を延ばす
  function output(t, on) {
    const last = ons.at(-1);
    if (on && last?.[2]) last[1] = t;
    else if (on) ons.push([t, t, true]);
    else if (last?.[2]) { last[1] = t; last[2] = false; }
    if (ons.length > 400) ons.splice(0, 100);
  }
  function mark(t, type) {
    marks.push({ t, type });
    if (marks.length > 400) marks.splice(0, 100);
  }
  function reset() { data.clear(); marks = []; ons = []; hold(false); }

  // ---------------- 描く ----------------
  // 時刻 t の値。その直前の値を使い、古すぎれば「ない」
  function at(name, t, hold) {
    const d = data.get(name);
    if (!d) return NaN;
    let a = 0, b = d.t.length;
    while (a < b) { const m = (a + b) >> 1; if (d.t[m] <= t) a = m + 1; else b = m; }
    return a && t - d.t[a - 1] <= hold ? d.y[a - 1] : NaN;
  }
  function range(k, t0, t1) {
    let lo = Infinity, hi = -Infinity;
    for (const [name] of k.lines) {
      const d = data.get(name);
      if (!d) continue;
      for (let i = d.t.length - 1; i >= 0 && d.t[i] >= t0; i--) if (d.t[i] <= t1 && d.y[i] === d.y[i]) { if (d.y[i] < lo) lo = d.y[i]; if (d.y[i] > hi) hi = d.y[i]; }
    }
    const none = lo > hi, rows = k.rows || 4;
    if (none) [lo, hi] = [0, 0];
    if (k.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (k.ref && refs[k.id]) hi = Math.max(hi, refs[k.id] * 1.05);
    const wide = Math.max(hi - lo, k.span);
    for (let div = niceCeil(wide / rows); ; div = niceCeil(div * 1.01)) {     // 目盛りを 1・2・5 の刻みにそろえ、全部が入る大きさにする
      const mid = k.zero && lo >= 0 ? 0 : k.zero && hi <= 0 ? -rows * div : Math.floor((lo - (rows * div - (hi - lo)) / 2) / div + 1e-9) * div;
      if (mid <= lo + 1e-9 && mid + rows * div >= hi - 1e-9) return { lo: mid, hi: mid + rows * div, div, rows, none };
    }
  }
  function drawWin(w, t0, t1) {
    const k = KINDS[w.kind], cv = w.cv, r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    const W = Math.round(r.width), H = Math.round(r.height);
    if (W < 40 || H < 30 || r.bottom < 0 || r.top > innerHeight) return;       // 見えていない
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = cv.getContext("2d"), s = range(k, t0, t1), fs = big >= 0 ? 12 : 10;
    const x = (t) => ((t - t0) / (t1 - t0)) * W, y = (v) => 3 + (1 - (v - s.lo) / (s.hi - s.lo)) * (H - 6);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#000"; c.fillRect(0, 0, W, H);
    c.fillStyle = ON;
    for (const [a, b, open] of ons) { const e = open && t1 - b < 1500 ? t1 : b; if (e > t0 && a < t1) c.fillRect(x(Math.max(a, t0)), 0, Math.max(x(Math.min(e, t1)) - x(Math.max(a, t0)), 1), H); }
    // 目盛り
    c.lineWidth = 1; c.strokeStyle = GRID; c.setLineDash([1, 3]);
    c.beginPath();
    for (let i = 1; i < DIVX; i++) { const px = Math.round((W * i) / DIVX) + 0.5; c.moveTo(px, 0); c.lineTo(px, H); }
    for (let i = 0; i <= s.rows; i++) { const py = Math.round(y(s.lo + i * s.div)) + 0.5; c.moveTo(0, py); c.lineTo(W, py); }
    c.stroke();
    // 基準の線
    const ref = k.ref && refs[k.id];
    if (ref) { c.strokeStyle = REF; c.lineWidth = 1.5; c.setLineDash([6, 4]); c.beginPath(); c.moveTo(0, y(ref)); c.lineTo(W, y(ref)); c.stroke(); }
    c.setLineDash([]);
    // 線。間引かずに全部の点を結ぶ（とがった所を落とさない）。5 分ぶんでも、遅い端末で 1 回 約 16 ms（2026-12-29 に測定）
    c.lineWidth = big >= 0 ? 2 : 1.6; c.lineJoin = c.lineCap = "round";
    k.lines.forEach(([name], n) => {
      const d = data.get(name);
      if (!d) return;
      let i = d.t.length;
      while (i > 0 && d.t[i - 1] >= t0) i--;
      if (i > 0) i--;
      c.strokeStyle = (k.colors || COLOR)[n];
      c.beginPath();
      let pen = false, last = 0, lone = null;
      for (; i < d.t.length && d.t[i] <= t1; i++) {
        if (d.y[i] !== d.y[i]) { pen = false; continue; }
        const px = x(d.t[i]), py = y(d.y[i]);
        if (pen && d.t[i] - last <= (k.hold || 1500)) { c.lineTo(px, py); lone = null; }
        else { if (lone) c.lineTo(lone[0] + 0.5, lone[1]); c.moveTo(px, py); lone = [px, py]; }
        pen = true; last = d.t[i];
      }
      if (lone) c.lineTo(lone[0] + 0.5, lone[1]);
      c.stroke();
    });
    // 開始・停止・異常の印
    c.font = `${fs}px ${MONO}`; c.textBaseline = "top"; c.textAlign = "center";
    for (const m of marks) {
      if (m.t < t0 || m.t > t1) continue;
      const px = Math.round(x(m.t)) + 0.5;
      [c.strokeStyle] = [c.fillStyle] = MARK[m.type];
      c.lineWidth = 1; c.globalAlpha = 0.6; c.beginPath(); c.moveTo(px, fs + 3); c.lineTo(px, H); c.stroke(); c.globalAlpha = 1;
      c.fillText(MARK[m.type][1], Math.min(Math.max(px, fs / 2), W - fs / 2), 1);
    }
    // 目盛りの数字：左の上と下、右下に 1 目盛りの大きさ
    const num = (v) => String(+v.toFixed(4)), label = (t, px, py, al, base) => {
      c.textAlign = al; c.textBaseline = base;
      const tw = c.measureText(t).width; c.fillStyle = "rgba(0,0,0,.65)"; c.fillRect(al === "left" ? px - 1 : px - tw - 1, base === "top" ? py - 1 : py - fs - 1, tw + 2, fs + 2);
      c.fillStyle = TEXT; c.fillText(t, px, py);
    };
    label(num(s.hi), 3, 3, "left", "top");
    label(num(s.lo), 3, H - 2, "left", "bottom");
    label(`${num(s.div)} ${k.per || k.unit}/div`, W - 3, H - 2, "right", "bottom");
    if (ref && y(ref) > 2 * fs) label(`${k.ref} ${num(ref)}`, W - 3, Math.min(y(ref) - 2, H - fs - 8), "right", "bottom");
    const why = k.need && missing.has(k.need) ? "地上のプログラムの書き込みが必要" : s.none ? "値なし" : "";
    if (why) { c.fillStyle = TEXT; c.textAlign = "center"; c.textBaseline = "middle"; c.font = `12px system-ui, "Yu Gothic UI", "Noto Sans JP", sans-serif`; c.fillText(why, W / 2, H / 2); }
    if (cursor !== null) { const px = Math.round(cursor * W) + 0.5; c.strokeStyle = "#fff"; c.lineWidth = 1; c.beginPath(); c.moveTo(px, 0); c.lineTo(px, H); c.stroke(); }
    w.cv.dataset.div = s.div; w.cv.dataset.note = why;
  }
  // 札の値。指しているときは、その時刻の値
  function paintNow(w, t) {
    const k = KINDS[w.kind];
    w.vals.forEach(([e, name]) => { const v = at(name, t, k.hold || 1500); text(e, v === v ? (+v.toFixed(k.digits) || 0).toFixed(k.digits) : "–"); });
  }
  function draw() {
    lastDraw = performance.now();
    const t1 = end(), t0 = t1 - span(), t = cursor === null ? t1 : t0 + cursor * (t1 - t0);
    wins.forEach((w, i) => { if (big < 0 || big === i) { drawWin(w, t0, t1); paintNow(w, t); } });
    text($(".t-at", root), cursor !== null ? `${((t1 - t) / 1000).toFixed(1)} 秒前の値` : heldAt ? "固定中（台車は動き続ける）" : "");
  }
  const redraw = () => { if (performance.now() - lastDraw >= DRAW_MS / 2) draw(); };

  // ---------------- 操作 ----------------
  function setKind(w, i, kind) {
    w.kind = kind;
    const k = KINDS[kind];
    $(".t-kind", w.e).value = kind;
    w.cv.setAttribute("aria-label", `${k.name}のグラフ。押すと大きくなり、もう一度押すと戻る`);
    w.now.replaceChildren();
    w.vals = k.lines.map(([name, label], n) => {
      const e = document.createElement("span"), key = document.createElement("i"), b = document.createElement("b");
      key.style.background = (k.colors || COLOR)[n];
      b.dataset.v = name; b.textContent = "–";
      e.append(key, label, b);
      w.now.append(e);
      return [b, name];
    });
    const u = document.createElement("small"); u.textContent = k.unit; w.now.append(u);
    w.e.classList.toggle("many", k.lines.length > 3);
  }
  function setBig(i) {
    big = i;
    grid.classList.toggle("big", i >= 0);
    wins.forEach((w, n) => w.e.classList.toggle("sel", n === i));
    if (i < 0) cursor = null;
    draw();
  }
  function hold(on) {
    heldAt = on ? performance.now() : 0;
    const b = $(".t-hold", root);
    b.classList.toggle("lit-warn", on); b.setAttribute("aria-pressed", on); b.textContent = on ? "固定を解除" : "表示を固定";
    draw();
  }
  wins.forEach((w, i) => {
    setKind(w, i, S.trend[i]);
    $(".t-kind", w.e).addEventListener("change", (e) => { S.trend[i] = e.target.value; setKind(w, i, e.target.value); save(); draw(); });
    const move = (e) => { const r = w.cv.getBoundingClientRect(); cursor = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1); redraw(); };
    // マウス：乗せると、その時刻の値。押すと拡大・元に戻す　指：押すと拡大。拡大中は、なぞるとその時刻の値
    w.cv.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || big === i) move(e); });
    w.cv.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse" && big === i) move(e); });
    w.cv.addEventListener("pointerleave", () => { cursor = null; redraw(); });
    w.cv.addEventListener("click", () => setBig(big === i ? -1 : i));
    w.cv.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setBig(big === i ? -1 : i); } });
  });
  $(".t-div", root).value = S.tdiv;
  $(".t-div", root).addEventListener("change", (e) => { S.tdiv = +e.target.value; save(); draw(); });
  $(".t-hold", root).addEventListener("click", () => hold(!heldAt));

  return {
    add, output, mark, reset, draw,
    sensors: () => S.trend.some((k) => ["temp", "imut", "hall", "acc"].includes(k)),   // 台車のセンサーの値が要る窓があるか
    ref: (r) => { refs = r; },                                            // 基準の線の値：{ amps, gap }
    need: (names) => { missing = new Set(names); },                       // 地上のプログラムが古くて、届かない値の名前
    start() { clearInterval(timer); timer = setInterval(() => { if (!document.hidden) redraw(); }, DRAW_MS); },
    stop() { clearInterval(timer); },
  };
}
