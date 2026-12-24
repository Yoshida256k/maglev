// DOM・書式・応答解析の小さな共通関数
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// "key=value" が並ぶ応答行 → オブジェクト
export function kv(line) {
  const o = {};
  for (const t of line.split(/\s+/)) {
    const i = t.indexOf("=");
    if (i > 0) o[t.slice(0, i)] = t.slice(i + 1);
  }
  return o;
}

export function niceCeil(x) {
  if (x <= 0) return 1;
  const e = Math.floor(Math.log10(x));
  for (const m of [1, 2, 5, 10]) if (m * 10 ** e >= x * 0.9999) return m * 10 ** e;
  return 10 ** (e + 1);
}

const g = (x, p) => String(Number(x.toPrecision(p)));

export function fmtHz(f) {
  if (f >= 1e6) return `${g(f / 1e6, 6)} MHz`;
  if (f >= 1e3) return `${g(f / 1e3, 6)} kHz`;
  return `${g(f, 6)} Hz`;
}

const SI = [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]];
export function fmtSI(v, unit, digits = 4) {
  if (!isFinite(v)) return "----";
  if (v === 0) return `0${unit}`;
  const a = Math.abs(v);
  for (const [s, p] of SI) if (a >= s * 0.99995) return `${(v / s).toPrecision(digits)}${p}${unit}`;
  return `${v.toExponential(2)}${unit}`;
}
