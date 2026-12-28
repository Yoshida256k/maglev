// 運転の記録（位置と振幅）から、台車とコイルの特性を求める。電流計はいらない。画面にもボードにも触らない
//   求めるもの：逆起電力 KE [V/(m/s)]（推力は 1 A あたり 1.5 × KE [N]）、素子で減る電圧 drop [V]、摩擦 fric [N]、
//               速さに比例する抵抗 drag [N/(m/s)]、床の磁石への引っかかり（レール 1 枚ごとの繰り返し）、
//               ホールセンサーの読みのゆがみ（マーカー磁石の間隔ごとの繰り返し。力の変化と取り違えないように、一緒に求める）
//   人が測って入れるもの：台車の重さ [kg]、1 相の抵抗 [Ω]、母線の電圧 [V]。10 % 間違えると、KE も 10 % ずれる
//   やり方：式で台車を動かしてみて、位置の読みとのずれが一番小さくなる値を探す。ずれは少しずつ直しながら進めるので、
//           長い記録でも外れていかない（速さを微分して合わせる方法は、雑音で 1〜2 割ずれた）
//   台車の動き方は firmware/s3/src/cart/sim.cpp の step()、制御は src/ground/motion.cpp の step() と同じ式
import { FLAG } from "./record.js";

const NH = 10;                      // 引っかかりを表す波の数（1 枚に 1〜10 周期）
const NE = 3;                       // 読みのゆがみを表す波の数（マーカー 1 間隔に 1〜3 周期）
const NC = 4 + 2 * NH, NP = NC + 2 * NE;   // 求める値：KE, drop, fric, drag, 引っかかりの cos × NH・sin × NH [N]、ゆがみの cos × NE・sin × NE [mm]
const WO = 2 * Math.PI * 2;         // 位置のずれを直しながら進める速さ [rad/s]。これより遅い変化は、式のずれとして残る
const PLL = 2 * Math.PI * 15;       // 台車のホールセンサーの追いかける計算（hall.cpp の WN）
const GRID = 230;                   // 引っかかりの表の細かさ
const CHUNK = 1500;                 // 一度に進める記録の数。続きは、画面のほかの処理をはさんでから
const START = [0.3, 1.2, 0.15, 0], STEP = [0.01, 0.05, 0.01, 0.01];
const CLIP = [0.1, 0.5, 0.1, 0.1];                                        // 1 回で動かす量の上限
const stepOf = (i) => STEP[i] ?? (i < NC ? 0.02 : 0.05), clipOf = (i) => CLIP[i] ?? (i < NC ? 0.15 : 0.5);
const LOW = [0.02, 0, 0, 0];

// 使える所：位置に合わせた運転で、位置が分かっていて、出力が入っている間。つながっている所ごとに分ける
export function segments(f) {
  const need = FLAG.SYNCED | FLAG.VALID | FLAG.SD, out = [];
  let a = -1;
  for (let i = 0; i <= f.n; i++) {
    const ok = i < f.n && (f.flags[i] & need) === need && (a < 0 || i === a || f.t[i] - f.t[i - 1] < 0.05);
    if (ok) { if (a < 0) a = i; continue; }
    if (a >= 0 && f.t[i - 1] - f.t[a] > 0.4) out.push([a, i]);
    a = i < f.n && (f.flags[i] & need) === need ? i : -1;
  }
  return out;
}

function cogTable(p, o, out) {
  for (let g = 0; g < GRID; g++) {
    let s = 0;
    for (let k = 1; k <= NH; k++) { const a = 2 * Math.PI * k * g / GRID; s += p[o + 3 + k] * Math.cos(a) + p[o + 3 + NH + k] * Math.sin(a); }
    out[g] = s;
  }
}
const cogAt = (tab, mm, period) => { let u = mm / period; u = (u - Math.floor(u)) * GRID; const i = Math.floor(u), w = u - i; return tab[i % GRID] * (1 - w) + tab[(i + 1) % GRID] * w; };

// 値の組 P（nSet 組）で台車を動かし、位置のずれ [mm] を E[記録の番号 × nSet + 組] に入れる
function* predict(runs, k, P, nSet, E) {
  const tabs = Array.from({ length: nSet }, (_, s) => { const t = new Float64Array(GRID); cogTable(P, s * NP, t); return t; });
  const wave = k.wave || 76, bent = k.pll;
  let row = 0, count = 0;
  for (const { f, segs } of runs) for (const [a, b] of segs) {
    const x = new Float64Array(nSet).fill(f.x[a] * 1e-3), v = new Float64Array(nSet).fill(f.v[a]), y = Float64Array.from(x), w = Float64Array.from(v);
    for (let i = a; i < b; i++, row++) {
      const T = i > a ? Math.min(f.t[i] - f.t[i - 1], 0.02) : 1e-3, n = Math.max(1, Math.round(T * 1000)), h = T / n;
      const U = f.m[i] * k.vdc / 2, xm = f.x[i] * 1e-3;
      for (let s = 0; s < nSet; s++) {
        const o = s * NP, KE = P[o], D = P[o + 1], F = P[o + 2], B = P[o + 3], tab = tabs[s];
        let X = x[s], V = v[s], Y = y[s], W = w[s];
        for (let q = 0; q < n; q++) {
          const e = U - KE * V, i1 = e > D ? (e - D) / k.r : e < -D ? (e + D) / k.r : 0;
          const df = (F + 0.02 * V * V) / k.mass * h, vn = V + (1.5 * KE * i1 - B * V + cogAt(tab, X * 1000 - k.cart / 2, k.cog)) / k.mass * h;
          V = vn > df ? vn - df : vn < -df ? vn + df : 0;
          X += V * h;
          if (k.pll) { Y += W * h; const g = X - Y; Y += 2 * PLL * g * h; W += PLL * PLL * g * h; } else { Y = X; }
        }
        let r = xm - Y;
        if (bent) for (let j = 1; j <= NE; j++) { const a = 2 * Math.PI * j * Y * 1000 / wave; r -= (P[o + NC + j - 1] * Math.cos(a) + P[o + NC + NE + j - 1] * Math.sin(a)) * 1e-3; }
        E[row * nSet + s] = r * 1000;
        X += 2 * WO * r * T; Y += 2 * WO * r * T;
        if (Math.abs(V) > 1e-4) V += WO * WO * r * T;
        x[s] = X; v[s] = V; y[s] = Y; w[s] = W;
      }
      if (++count % CHUNK === 0) yield;
    }
  }
}

function solve(A, g, n) {           // 対称な連立方程式（枢軸つきの消去）。逆行列の対角もいるので、右辺に単位行列も並べる
  const w = 2 * n, M = Array.from({ length: n }, (_, i) => { const r = new Float64Array(w + 1); for (let j = 0; j < n; j++) r[j] = A[i * n + j]; r[n + i] = 1; r[w] = g[i]; return r; });
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    for (let j = c; j <= w; j++) M[c][j] /= d;
    for (let i = 0; i < n; i++) if (i !== c && M[i][c]) { const q = M[i][c]; for (let j = c; j <= w; j++) M[i][j] -= q * M[c][j]; }
  }
  return { x: M.map((r) => r[w]), diag: M.map((r, i) => r[n + i]) };
}

const median = (a) => { const s = Float64Array.from(a).sort(); return s[s.length >> 1]; };

// records：[fast, ...]（record.js の形）。known：{ vdc [V], r [Ω], mass [kg], cart [mm], cog [mm]（引っかかりの周期）, pll（ホールセンサーで読んだ記録か）, wave [mm]（マーカー磁石の間隔） }
// 戻り値：{ ke, drop, fric, drag, cogMax（記録が十分ある場所だけ）, cog: 表 [N], bend: 読みのゆがみの最大 [mm], sd: { ke, ... }（見込みの誤差）, rms [mm], n, seconds }。使える所が足りなければ null
export async function identify(records, known, { start, progress, cancelled = () => false, iterations = 9 } = {}) {
  const runs = records.map((f) => ({ f, segs: segments(f) })), n = runs.reduce((s, r) => s + r.segs.reduce((a, [i, j]) => a + j - i, 0), 0);
  const seconds = runs.reduce((s, r) => s + r.segs.reduce((a, [i, j]) => a + r.f.t[j - 1] - r.f.t[i], 0), 0);
  if (seconds < 2) return null;
  const set = NP + 1, P = new Float64Array(set * NP), E = new Float64Array(n * set), w = new Float64Array(n), A = new Float64Array(NP * NP), g = new Float64Array(NP);
  const p = new Float64Array(NP), step = Float64Array.from({ length: NP }, (_, i) => stepOf(i));
  (start ? [start.ke, start.drop, start.fric, start.drag] : START).forEach((v, i) => { p[i] = v; });
  let rms = 0, sol = null, before = Infinity;
  for (let it = 0; it < iterations; it++) {
    for (let s = 0; s < set; s++) { P.set(p, s * NP); if (s) P[s * NP + s - 1] += step[s - 1]; }
    for (const g1 = predict(runs, known, P, set, E); !g1.next().done;) {
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled()) throw new Error("中止しました");
    }
    // 式に合わない所（引っかかって止まった所など）の重みを下げて、最小二乗
    const abs = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) { const e = E[i * set]; abs[i] = Math.abs(e); sum += e * e; }
    rms = Math.sqrt(sum / n);
    const c = 3 * median(abs) + 1e-9;
    let ww = 0;
    A.fill(0); g.fill(0);
    const J = new Float64Array(NP);
    for (let i = 0; i < n; i++) {
      const e = E[i * set]; w[i] = 1 / (1 + (e / c) ** 2); ww += w[i] * e * e;
      for (let a = 0; a < NP; a++) J[a] = (E[i * set + a + 1] - e) / step[a];
      for (let a = 0; a < NP; a++) { const q = w[i] * J[a]; g[a] -= q * e; for (let b = 0; b <= a; b++) A[a * NP + b] += q * J[b]; }
    }
    // 分からない値（あまり動きに出ないもの）が暴れないように、引っかかり・ゆがみ・速さに比例する抵抗は 0 へ弱く引く
    const s2 = ww / n;
    for (let a = 0; a < NP; a++) {
      for (let b = 0; b < a; b++) A[b * NP + a] = A[a * NP + b];
      const soft = a === 3 ? 0.15 : a >= NC ? 1 : a > 3 ? 0.12 : Infinity;   // 引き戻す強さ：このくらいまではあり得る（引っかかりは、1 つの波あたり）
      A[a * NP + a] = A[a * NP + a] * 1.001 + 1e-9;
      if (soft < Infinity) { const k = s2 * 50 / soft ** 2; A[a * NP + a] += k; g[a] -= k * p[a]; }
    }
    sol = solve(A, g, NP);
    for (let a = 0; a < NP; a++) p[a] = Math.max(p[a] + Math.max(-clipOf(a), Math.min(clipOf(a), sol.x[a])), LOW[a] ?? -Infinity);
    progress?.((it + 1) / iterations);
    if (it > 3 && Math.abs(before - rms) < 2e-4 * rms) break;
    before = rms;
  }
  // 誤差の見込み：となりどうしの読みのずれは似ているので、その分だけ記録の数を割り引く
  let lag = 1, r0 = 0;
  for (let i = 0; i < n; i++) r0 += E[i * set] ** 2;
  for (let d = 1; d < Math.min(400, n >> 2); d++) { let s = 0; for (let i = d; i < n; i++) s += E[i * set] * E[(i - d) * set]; if (s < 0.05 * r0) break; lag += 2 * s / r0; }
  const err = (i) => Math.sqrt(Math.max(0, sol.diag[i]) * (r0 / n) * lag), tab = new Float64Array(GRID);
  cogTable(p, 0, tab);
  // 引っかかりの最大は、記録が十分ある場所だけで見る（速く 1 回ずつ通っただけの場所では、当てにならない）
  const seen = new Float64Array(23);
  for (const { f, segs } of runs) for (const [a, b] of segs) for (let i = a; i < b; i++) { const u = (f.x[i] - known.cart / 2) / known.cog; seen[Math.min(22, Math.floor((u - Math.floor(u)) * 23))]++; }
  const cogMax = tab.reduce((m, v, i) => (seen[Math.min(22, Math.floor(i / 10))] > 0.4 * n / 23 ? Math.max(m, Math.abs(v)) : m), 0);
  let bend = 0;
  if (known.pll) for (let i = 0; i < 76; i++) { let e = 0; for (let j = 1; j <= NE; j++) { const a = 2 * Math.PI * j * i / 76; e += p[NC + j - 1] * Math.cos(a) + p[NC + NE + j - 1] * Math.sin(a); } bend = Math.max(bend, Math.abs(e)); }
  return { ke: p[0], drop: p[1], fric: p[2], drag: p[3], cog: Array.from(tab), cogMax, cogPeriod: known.cog, bend,
    sd: { ke: err(0), drop: err(1), fric: err(2), drag: err(3) }, rms, n, seconds, known: { ...known } };
}

// ---------------- 求めた特性で、位置決め（GOTO）を動かしてみる ----------------
// plant：identify() の結果（known つき）。par：地上のパラメータ（名前 → 値）。more：悪い条件 { ke, fric, cog, mass, delay }（倍率と、読みの遅れ [ms]）
// 戻り値：{ over：行きすぎ [mm], err：止まった位置のずれ [mm], time [s], vmax [m/s], ok：着いたか, x：[ms ごとの位置] }
export function simulateGoto(plant, par, from, to, more = {}) {
  const k = plant.known, KE = plant.ke * (more.ke ?? 1), F = plant.fric * (more.fric ?? 1), M = k.mass * (more.mass ?? 1), cg = more.cog ?? 1, D = plant.drop;
  const lo = par.L_CART_MM + par.END_MM, hi = par.L_RAIL_MM - par.END_MM, half = par.VDC / 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const delay = Math.max(1, Math.round(more.delay ?? 2)), hist = new Array(delay).fill([from, 0]), dir = Math.sign(to - from), dt = 1e-3;
  let x = from * 1e-3, v = 0, Y = x, W = 0, vref = 0, integ = 0, inside = 0, over = 0, vmax = 0;
  const xs = [];
  for (let t = 0; t < 15000; t++) {
    hist.push([Y * 1000, W]);
    const [px, pv] = hist.shift(), e = to - px;
    const top = Math.min(par.V_GOTO, Math.sqrt(2 * 0.7 * par.ACC_MAX * Math.abs(e) * 1e-3));
    let goal = clamp(par.KP_X * e * 1e-3, -top, top);
    const room = Math.max(0, goal >= 0 ? hi - px : px - lo), a = (par.KE > 0 ? 0.7 : 0.25) * par.ACC_MAX, end = Math.min(par.KP_X * room * 1e-3, Math.sqrt(2 * a * room * 1e-3));
    goal = clamp(goal, -end, end);
    vref = clamp(clamp(goal, vref - par.ACC_MAX * dt, vref + par.ACC_MAX * dt), pv - 0.5, pv + 0.5);
    const er = vref - pv, wl = Math.PI * pv / (par.TAU_MM * 1e-3) * par.L_COIL * 1e-3 * par.I_COIL_MAX, z = Math.hypot(par.I_COIL_MAX * par.R_COIL + par.V_DROP, wl) / half, e0 = par.KE * pv / half;
    let a0 = e0 - z, a1 = e0 + z;
    if (par.KE === 0 && pv > 0.2) a0 = 0;
    if (par.KE === 0 && pv < -0.2) a1 = 0;
    a0 = clamp(a0, -par.M_ABS, par.M_ABS); a1 = clamp(a1, -par.M_ABS, par.M_ABS);
    let u = par.KE * vref / half + par.KP_V * er + integ;
    u += par.V_DROP / half * clamp((u - e0) / 0.01, -1, 1);
    if ((u < a1 || er < 0) && (u > a0 || er > 0)) integ = clamp(integ + par.KI_V * er * dt, -par.M_ABS, par.M_ABS);
    const U = clamp(u, a0, a1) * half, q = U - KE * v, i = q > D ? (q - D) / k.r : q < -D ? (q + D) / k.r : 0;
    const df = (F + 0.02 * v * v) / M * dt, vn = v + (1.5 * KE * i - plant.drag * v + cg * cogAt(plant.cog, x * 1000 - k.cart / 2, plant.cogPeriod)) / M * dt;
    v = vn > df ? vn - df : vn < -df ? vn + df : 0;
    x += v * dt;
    Y += W * dt; const g = x - Y; Y += 2 * PLL * g * dt; W += PLL * PLL * g * dt;
    xs.push(x * 1000);
    vmax = Math.max(vmax, Math.abs(v));
    over = Math.max(over, (x * 1000 - to) * dir);
    inside = Math.abs(e) <= par.POS_TOL && Math.abs(pv) < 0.02 ? inside + 1 : 0;
    if (inside >= Math.max(par.T_SETTLE, 1)) return { over, err: x * 1000 - to, time: t / 1000, vmax, ok: true, x: xs };
    if (x * 1000 > par.L_RAIL_MM || x * 1000 < par.L_CART_MM) return { over, err: x * 1000 - to, time: t / 1000, vmax, ok: false, end: true, x: xs };   // 端を越えた
  }
  return { over, err: x * 1000 - to, time: 15, vmax, ok: false, x: xs };
}

const BAD = [{}, { ke: 0.8, fric: 1.5, cog: 1.5 }, { ke: 1.2, fric: 0.5, cog: 1.5 }, { ke: 0.8, mass: 1.15, fric: 0.5, delay: 5 }, { ke: 1.2, mass: 0.9, delay: 5 }];   // 見込みが外れたとき
// 悪い条件でも、目標のそばで止まれるか。端から端までの往復で見る
export function stops(plant, par, limit = 12) {
  const a = par.L_CART_MM + par.END_MM + 15, b = par.L_RAIL_MM - par.END_MM - 15;
  return BAD.every((more) => [[a, b], [b, a]].every(([p, q]) => { const r = simulateGoto(plant, par, p, q, more); return r.ok && r.over < limit; }));
}

const down = (v, d) => Math.floor(v * 10 ** d + 1e-9) / 10 ** d;
export const SAFE = 0.8;            // KE と V_DROP は、大きすぎると電流が上限を超える。求めた値の 8 割にする
const ACCS = [4, 3.5, 3, 2.5, 2, 1.8, 1.5, 1.2, 1, 0.8, 0.6, 0.5, 0.4, 0.3];

// 求めた特性から、地上に入れる値を決める。ACC_MAX は、今（par）の 2 倍まで。くり返し校正すると、少しずつ上がる
// 戻り値：{ KE, V_DROP, KP_V, KI_V, KP_X, ACC_MAX }（決められなければ、その値は入れない）
export function propose(plant, par) {
  const k = plant.known, out = { KE: down(SAFE * plant.ke, 2), V_DROP: Math.min(1.5, down(SAFE * plant.drop, 2)) };
  const gain = 1.5 * plant.ke * (k.vdc / 2) / (k.r * k.mass), w = 20;     // 振幅 1 あたりの加速度 [m/s²] と、速度の制御の速さ [rad/s]
  out.KP_V = +Math.min(10, Math.max(0.1, w / gain)).toPrecision(2);
  out.KI_V = +(out.KP_V * w / 4).toPrecision(2);
  out.KP_X = w / 4;
  const acc = ACCS.find((a) => a <= 2 * par.ACC_MAX && a <= limits(plant, par).acc * 0.7 && stops(plant, { ...par, ...out, ACC_MAX: a, V_GOTO: Math.max(par.V_GOTO, 1) }));
  if (acc) out.ACC_MAX = acc;
  return out;
}

// 今の電流と振幅の上限で出せる力。current：コイルの電流の上限と、振幅の上限のうち、先に当たるほう
export function limits(plant, par) {
  const k = plant.known, i = Math.min(par.I_COIL_MAX, Math.max(0, (par.M_ABS * k.vdc / 2 - plant.drop) / k.r));
  const force = 1.5 * plant.ke * i;
  return { current: i, force, acc: Math.max(0, force - plant.fric) / k.mass, by: i < par.I_COIL_MAX ? "M_ABS" : "I_COIL_MAX" };
}
