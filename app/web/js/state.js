// 画面の設定値。端末ごとに localStorage へ保存する
const DEFAULT = {
  pwm: { f: 1000, duty: 50 },
  wave: { type: "SINE", f: 1000, amp: 100, ofs: 50 },
  sim: { mode: "rc", R: 1000, CnF: 10 },
  method: "auto",
  scope: {
    mode: "gen", panel: "gen1", menu: "meas", run: true,
    on: { gen: { 1: true, 2: true, 3: false, 4: false }, inv: { 1: true, 2: true, 3: true, M: true } },
    trig: { gen: { src: "1", slope: "rise", auto: true, level: 1.65 },
            inv: { src: "1", slope: "rise", auto: true, level: 1.65 } },
    meas: { gen: [{ t: "freq", s: "1" }, { t: "duty", s: "1" }, { t: "freq", s: "2" }, { t: "vpp", s: "2" }],
            inv: [{ t: "freq", s: "1" }, { t: "phase", s: "1", s2: "2" }, { t: "vrms", s: "M" }, { t: "vpp", s: "M" }] },
    msel: { t: "freq", s: "1", s2: "2" },
    stats: false,
    cur: { mode: "off", src: "1", x1: 0.35, x2: 0.65, y1: 0.3, y2: 0.6 },
    fft: { on: false, src: { gen: "1", inv: "M" }, win: "hann", span: "auto", peaks: true, dbDiv: 10 },
    invView: "avg", mAll: false, ch1b: false,
    h: { gen: { mode: "auto", tdiv: 1e-3 }, inv: { mode: "auto", tdiv: 1e-3 } },   // 時間軸 (自動 / 手動)
    interp: true,                                                                   // 補間表示 (アニメーション)
    tpos: { gen: 0.5, inv: 0.5 },     // トリガ位置 (画面の割合)
    acq: "auto",                      // 取込モード: auto / normal / hires
    preview: false,                   // 接続中でも出力 OFF 時に設定値を表示する
  },
};
const STORE_KEY = "fgen-ui-v1";
const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
function merge(def, saved) {
  if (!isObj(def) || !isObj(saved)) return saved === undefined ? structuredClone(def) : saved;
  const out = {};
  for (const k of new Set([...Object.keys(def), ...Object.keys(saved)])) {
    out[k] = k in saved ? (isObj(def[k]) ? merge(def[k], saved[k]) : saved[k]) : structuredClone(def[k]);
  }
  return out;
}
export let S = structuredClone(DEFAULT);
try { S = merge(DEFAULT, JSON.parse(localStorage.getItem(STORE_KEY) || "{}")); } catch {}
delete S.view;
if (typeof S.scope.fft.span === "number" && S.scope.fft.span <= 1) S.scope.fft.span = "auto";   // 旧形式 (画面比) から移行
if (typeof S.scope.fft.src === "string") S.scope.fft.src = { gen: S.scope.fft.src === "M" ? "1" : S.scope.fft.src, inv: S.scope.fft.src };
export const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch {} };
export const SC = () => S.scope;
