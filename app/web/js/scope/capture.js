// 表示 1 画面分の計算: トリガ・時間軸・自動測定・FFT。結果を frame に入れる (描画は scope.js と readouts.js)
import { niceCeil } from "../util.js";
import { SC } from "./state.js";
import { buildChannels } from "./signals.js";
import { MEAS_N, FFT_N, WINDOWS, record, measure, spectrum, peaks } from "./measure.js";

export let frame = null;
export const stats = new Map();            // 測定の統計

// トリガ点 (画面中央) を探す。見つからなければ null (Auto = 自由走行)
function findTrigger(ch, L, slope, tw, P) {   // 探索は t = tw から (どのトリガ位置でも t0 >= 0)
  const rise = slope !== "fall";
  // 刻みはキャリア等と同期しないよう無理数比にする (同期するとストロボ的に同じ位相ばかり見てしまう)
  const start = tw, len = P ? 2.2 * P : tw, step = ((P || tw) / 400) * 0.6180339887;
  for (let t = start; t < start + len; t += step) {
    const v0 = ch.v(t);
    if (rise ? v0 >= L : v0 <= L) continue;
    const [lo, hi] = ch.span(t, t + step);
    if (rise ? hi < L : lo > L) continue;
    let a = t, b = t + step;
    for (let i = 0; i < 40; i++) {
      const m = (a + b) / 2;
      const [l2, h2] = ch.span(a, m);
      if (rise ? h2 >= L : l2 <= L) b = m; else a = m;
    }
    return b;
  }
  return null;
}

function midLevel(ch, P, tw) {
  const span = P || tw;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i <= 1000; i++) {
    const v = ch.v((2 * span * i) / 1000);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return (lo + hi) / 2;
}

// FFT の表示上限周波数。自動 = ソースの基本波の 25 次まで (周期が無ければ画面区間から)
export const FFT_SPANS = [];
for (let e = 2; e <= 7; e++) for (const m of [1, 2, 5]) FFT_SPANS.push(m * 10 ** e);   // 100 Hz .. 50 MHz
export const FFT_DBDIV = [1, 2, 5, 10, 20];
function fftSpan(src, tw) {
  const sp = SC().fft.span;
  if (sp !== "auto") return sp;
  if (src.period > 0 && isFinite(src.period)) return Math.min(niceCeil(25 / src.period), 5e7);
  return niceCeil(FFT_N / tw / 4);
}

// 時間軸の刻み (1-2-5 系列、10 ns/div 〜 10 s/div)
export const TDIVS = [];
for (let e = -8; e <= 1; e++) for (const m of [1, 2, 5]) if (m * 10 ** e <= 10) TDIVS.push(m * 10 ** e);

let lastMeasAt = 0;
let forceFft = false, lastFft = null, lastFftKey = "", lastFftAt = 0, fftTrail = 0;

export function compute(st, redraw) {
  const sc = SC(), mode = sc.mode;
  const b = buildChannels(st);
  const byId = Object.fromEntries(b.channels.map((c) => [c.id, c]));
  const on = sc.on[mode];
  const tr = sc.trig[mode];
  const tch = byId[tr.src] || b.channels[0];
  // 自動時間軸は「画面で見える繰り返し」(tbPeriod) が 3 周期以上入るように選ぶ
  const P = tch.tbPeriod > 0 && isFinite(tch.tbPeriod) ? tch.tbPeriod : null;
  const hz = sc.h[mode];
  const tdiv = hz.mode === "manual" ? hz.tdiv : P ? niceCeil((3 * P) / 10) : b.defaultTdiv;
  const tw = tdiv * 10;
  const autoLevel = midLevel(tch, P, tw);
  const level = tr.auto ? autoLevel : tr.level;
  const tc = findTrigger(tch, level, tr.slope, tw, P);
  const tpos = sc.tpos[mode];
  const t0 = tc === null ? 0 : tc - tpos * tw;

  const recs = new Map();
  const rec = (id) => {
    if (!byId[id]) return null;
    if (!recs.has(id)) recs.set(id, record(byId[id], t0, tw, MEAS_N));
    return recs.get(id);
  };
  const nowM = performance.now();
  const reuseMeas = st.inv && st.inv.moving && frame && frame.meas && frame.mode === mode &&
                    frame.meas.length === sc.meas[mode].length && nowM - lastMeasAt < 200;
  const meas = reuseMeas ? frame.meas : sc.meas[mode].map((m) => {
    const r = rec(m.s);
    const v = r ? measure(m.t, r, m.t === "phase" ? rec(m.s2) : null) : NaN;
    const key = `${mode}|${m.t}|${m.s}|${m.s2 || ""}`;
    if (sc.stats && isFinite(v)) {
      const s = stats.get(key) || { n: 0, sum: 0, min: Infinity, max: -Infinity };
      s.n++; s.sum += v; s.min = Math.min(s.min, v); s.max = Math.max(s.max, v);
      stats.set(key, s);
    }
    return { ...m, v, key };
  });
  if (!reuseMeas) lastMeasAt = nowM;

  let fft = null;
  const fs = sc.fft;
  const fftSrc = byId[fs.src[mode]] ? fs.src[mode] : b.channels[0].id;   // 無いソースは 1 番目へ
  const fftKey = JSON.stringify([mode, fs, fftSrc]);
  const now = performance.now();
  if (fs.on && !forceFft && lastFft && lastFftKey === fftKey && now - lastFftAt < 250) {
    // 連続更新中 (アニメーション・スライダー操作) は FFT を 250 ms に 1 回までにする。最後に必ず計算し直す
    fft = lastFft;
    clearTimeout(fftTrail);
    fftTrail = setTimeout(() => { forceFft = true; redraw(); }, 260);
  } else if (fs.on) {
    // 実機の FFT と同様に、表示スパンから記録時間を決める (画面の時間軸とは独立)
    //   サンプリング = 4 × スパン、記録 = FFT_N 点 → 分解能 Δf = スパン / (FFT_N / 4)
    const src = byId[fftSrc];
    const fmax = fftSpan(src, tw);
    const rec = record(src, t0, FFT_N / (4 * fmax), FFT_N, 8, fmax);
    let lo = Infinity, hi = -Infinity;
    for (const v of rec.x) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const flat = !(hi - lo > 1e-9);           // 出力 OFF などで振幅 0
    const sp = spectrum(rec, fs.win);
    let mx = -Infinity;
    for (let k = 0; k < sp.db.length && k * sp.df <= fmax; k++) if (sp.db[k] > mx) mx = sp.db[k];
    const dbDiv = fs.dbDiv || 10;
    const refDb = Math.max(Math.ceil((mx + 0.3 * dbDiv) / dbDiv) * dbDiv, -40);   // 最大ピークが上端付近に来る
    fft = { sp, fmax, refDb, dbDiv, src: fftSrc, winLabel: WINDOWS[fs.win].label, dur: FFT_N / (4 * fmax),
            peaks: fs.peaks && !flat ? peaks(sp, 5, fmax, refDb - 8 * dbDiv) : [],
            empty: flat ? `信号がありません（CH${fftSrc}: ${src.off ? "出力 OFF" : "振幅 0"}）` : "" };
    lastFft = fft; lastFftKey = fftKey; lastFftAt = now;
  }
  forceFft = false;

  frame = { mode, all: b.channels, byId, channels: b.channels.filter((c) => on[c.id]),
            t0, tw, tdiv, tpos, delay: (0.5 - tpos) * tw, acq: sc.acq, manual: hz.mode === "manual", trig: { ch: tch, level, autoLevel, status: tc === null ? "Auto" : "Trig'd", slope: tr.slope },
            fft, note: b.note, phasor: b.phasor, meas };
}

// 間引いた FFT を計算し直す必要があるか (入力が同じでも compute を呼ぶ)
export const fftDue = () => forceFft;
