// 波形の上のステータスバーと、右のサイドバー (測定値・カーソル・FFT ピーク)
import { $, fmtSI } from "../util.js";
import { SC } from "./state.js";
import { COLORS } from "./signals.js";
import { MEAS_TYPES } from "./measure.js";
import { frame, stats } from "./capture.js";

function fmtMeas(t, v) {
  if (!isFinite(v)) return "----";
  const u = MEAS_TYPES[t].unit;
  if (u === "%") return `${v.toFixed(2)}%`;
  if (u === "°") return `${v.toFixed(1)}°`;
  return fmtSI(v, u);
}

// 内容が変わったときだけ書き換える (毎フレーム作り直すとクリックが失われる)
function setHtml(el, html) {
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

export function renderStatus(invMode) {
  const sc = SC(), f = frame;
  const h = [];
  const modeLabel = f.mode === "gen" ? "信号源" : `INV ${invMode}`;
  h.push(`<div class="sb"><span class="lbl">${modeLabel}</span></div>`);
  for (const ch of f.all) {
    if (!sc.on[f.mode][ch.id]) continue;
    h.push(`<div class="sb"><span class="tag" style="background:${ch.color}">${ch.id}</span>${ch.label} ${fmtSI(ch.vdiv, "V/", 3)}${ch.off ? ' <span class="lbl">OFF</span>' : ""}</div>`);
  }
  h.push(`<div class="sb grow"></div>`);
  h.push(`<div class="sb click" data-act="horiz" title="クリックで時間軸メニュー"><span class="lbl">H</span>${fmtSI(f.tdiv, "s/", 4)}${f.manual ? ' <span class="lbl">手動</span>' : ""}</div>`);
  h.push(`<div class="sb"><span class="lbl">▼</span>${fmtSI(f.delay, "s", 4)}</div>`);
  if (f.hires) h.push(`<div class="sb"><span class="lbl">Hi-Res</span></div>`);
  const tc = f.trig.ch;
  h.push(`<div class="sb"><span class="lbl">${f.trig.status}</span><span class="tag" style="background:${tc.color}">${tc.id}</span>${f.trig.slope === "fall" ? "↓" : "↑"} ${fmtSI(f.trig.level, "V", 3)}</div>`);
  h.push(`<div class="sb ${sc.run ? "run" : "stop"}">${sc.run ? "Run" : "Stop"}</div>`);
  setHtml($("#statusbar"), h.join(""));
}

export function renderSidebar() {
  const sc = SC(), f = frame;
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const tagOf = (id) => `<span class="m-tag" style="background:${COLORS[id]}">${id}</span>`;
  const h = [];
  h.push(`<div class="sb-sec"><div class="sb-h">測定</div><div class="m-list">`);
  if (!f.meas.length) h.push(`<div class="m-name">測定キー → 追加</div>`);
  for (const m of f.meas) {
    const name = MEAS_TYPES[m.t].label + (m.t === "phase" ? ` ${m.s}→${m.s2}` : "");
    h.push(`<div class="m-row">${tagOf(m.s)}<span class="m-name">${esc(name)}</span><span class="m-val">${fmtMeas(m.t, m.v)}</span>`);
    const s = stats.get(m.key);
    if (sc.stats && s) h.push(`<span class="m-stat">μ ${fmtMeas(m.t, s.sum / s.n)}  ↓${fmtMeas(m.t, s.min)} ↑${fmtMeas(m.t, s.max)} n=${s.n}</span>`);
    h.push(`</div>`);
  }
  h.push(`</div></div>`);

  const cu = sc.cur;
  if (cu.mode !== "off") {
    const rows = [];
    if (cu.mode === "x" || cu.mode === "xy") {
      const t1 = (cu.x1 - 0.5) * f.tw, t2 = (cu.x2 - 0.5) * f.tw, dt = t2 - t1;
      rows.push(["X1", fmtSI(t1, "s")], ["X2", fmtSI(t2, "s")], ["ΔX", fmtSI(dt, "s")], ["1/ΔX", dt ? fmtSI(1 / Math.abs(dt), "Hz") : "----"]);
    }
    if (cu.mode === "y" || cu.mode === "xy") {
      const ch = f.byId[cu.src] || f.all[0];
      const yv = (fr) => ((0.5 - fr) * 8 - ch.pos) * ch.vdiv;
      const v1 = yv(cu.y1), v2 = yv(cu.y2);
      rows.push([`Y1(${ch.id})`, fmtSI(v1, "V")], ["Y2", fmtSI(v2, "V")], ["ΔY", fmtSI(v2 - v1, "V")]);
    }
    h.push(`<div class="sb-sec"><div class="sb-h">カーソル</div><div class="m-list">`);
    for (const [k, v] of rows) h.push(`<div class="c-row"><span>${k}</span><span>${v}</span></div>`);
    h.push(`</div></div>`);
  }
  if (f.fft && f.fft.peaks.length) {
    h.push(`<div class="sb-sec"><div class="sb-h">FFT ピーク (${f.fft.src})</div><div class="m-list">`);
    f.fft.peaks.forEach((p, i) => h.push(`<div class="c-row"><span>${i + 1}</span><span>${fmtSI(p.f, "Hz")} ${p.db.toFixed(1)}dBV</span></div>`));
    h.push(`</div></div>`);
  }
  setHtml($("#sidebar"), h.join(""));
}
