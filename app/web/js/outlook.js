// 目標の 30 km/h に、何が足りないかの見通し。試験用レールで測った特性から、円のコース（本番）で出せる速さを見積もる
//   考え方と数字の出どころは docs/30km毎時への道.md。数字を変えたら、そちらも直す

export const GOAL = 30 / 3.6;       // [m/s]
// 試験用レール（計算値。測った結果があれば、そちらを使う）
const RAIL = { KE: 0.30, R: 1.07, mass: 0.30, fric: 0.16, drag: 0, drop: 1.3, usable: 0.399, VDC: 24, iMax: 2.5 };
// 円のコース：第二案の設計値。KE は推力の見積もり 2.6 N（2.5 A）から。1 区間・1 相は 2 個直列
export const RING = { KE: 0.69, R: 0.48, L: 0.38e-3, mass: 0.5, tau: 0.0375, radius: 0.4775, VDC: 24, iMax: 2.5, mMax: 0.8 };
const ROLL = [0.005, 0.02];         // 遠心力で押し付けられるローラーの、転がりの抵抗の割合。測っていないので幅で見る
const AIR = 0.003;                  // 空気抵抗 [N/(m/s)²]：断面 約 10 × 4 cm、抵抗係数 1 とした見積もり
const M_NOW = 0.3;                  // 今の振幅の上限（params.h の M_CEIL）

// 円のコースを速さ v で走り続けるのに要る力 [N]・電流 [A]・振幅
export function ringNeed(v, k, roll, extra = 0) {
  const press = k.mass * v * v / k.radius, force = k.fric + k.drag * v + AIR * v * v + roll * press + extra, i = force / (1.5 * k.KE), w = Math.PI * v / k.tau;
  const volt = Math.hypot(k.KE * v + k.R * i + k.drop, w * k.L * i);
  return { press, force, i, volt, m: volt / (k.VDC / 2) };
}
// 電流と振幅の上限の中で、出せる一番の速さ [m/s]
export function ringTop(k, roll, mMax) {
  let v = 0;
  for (; v < 20; v += 0.01) { const n = ringNeed(v, k, roll); if (n.i > k.iMax || n.m > mMax) break; }
  return v;
}

// m：自動校正の summary（なければ計算値）
export function outlook(m = null) {
  const q = m?.measured, r = { ...RAIL, ...(q ? { KE: q.KE, fric: q.friction_N, drag: q.drag_N_per_mps, drop: q.V_DROP, mass: m.input.mass_kg, R: m.input.R_COIL, VDC: m.input.VDC, iMax: m.params?.I_COIL_MAX ?? RAIL.iMax } : {}) };
  const mRail = m?.params?.M_ABS ?? M_NOW, iRail = Math.min(r.iMax, Math.max(0, (mRail * r.VDC / 2 - r.drop) / r.R)), acc = Math.max(0, 1.5 * r.KE * iRail - r.fric) / r.mass;
  const usable = m?.params ? (m.params.L_RAIL_MM - m.params.L_CART_MM - 2 * m.params.END_MM) * 1e-3 : r.usable;
  // 磁石やすき間が計算とどれだけ違うかは、本番のコースにも同じ割合で効くとみなす。摩擦は重さに比例するとみなす
  const scale = r.KE / RAIL.KE, k = { ...RING, KE: RING.KE * scale, drop: r.drop, fric: r.fric * RING.mass / r.mass, drag: r.drag };
  const lo = ringNeed(GOAL, k, ROLL[0]), hi = ringNeed(GOAL, k, ROLL[1]), force = 1.5 * k.KE * k.iMax;
  const accRing = Math.max(0, force - hi.force) / k.mass, dist = accRing > 0 ? GOAL * GOAL / 2 / accRing : Infinity;
  return { measured: !!q, sim: !!m?.sim, scale, rail: { acc, top: Math.sqrt(acc * usable), need: acc > 0 ? GOAL * GOAL / 2 / acc : Infinity, usable, current: iRail }, k,
    now: ringTop(k, ROLL[1], M_NOW), full: ringTop(k, ROLL[1], RING.mMax),
    rows: [
      ["振幅の上限", `${M_NOW}（今のプログラム）`, `${lo.m.toFixed(2)}〜${hi.m.toFixed(2)}`, M_NOW >= hi.m, "上げるのは、実機で電流と温度を測り、了承を得てから"],
      ["振幅の上限（仕様の 0.8）", `${RING.mMax}`, `${lo.m.toFixed(2)}〜${hi.m.toFixed(2)}`, RING.mMax >= hi.m, "母線の電圧を上げると、余裕が増える（30 V まで）"],
      ["推力（2.5 A）", `${force.toFixed(2)} N`, `${lo.force.toFixed(2)}〜${hi.force.toFixed(2)} N`, force >= hi.force, `遠心力 ${lo.press.toFixed(0)} N で壁に押し付けられるローラーの抵抗しだい。測っていない`],
      ["30 km/h までの加速", accRing > 0 ? `${accRing.toFixed(1)} m/s²` : "加速できない", accRing > 0 ? `${dist.toFixed(0)} m（${(dist / 3).toFixed(1)} 周）` : "–", accRing > 0.5, "抵抗が大きいほうの見積もり"],
      ["磁界の周波数", "PWM 20 kHz", `${(GOAL / 2 / k.tau).toFixed(0)} Hz（比 ${(20000 / (GOAL / 2 / k.tau)).toFixed(0)}）`, true, "20 倍以上あればよい"],
    ] };
}

export function outlookText(o) {
  const km = (v) => `${(v * 3.6).toFixed(1)} km/h`;
  return [
    o.measured ? `${o.sim ? "模擬走行で" : "試験用レールで"}測った値から（計算値に対して、推力は ${(o.scale * 100).toFixed(0)} %）` : "計算値から（まだ測っていない）",
    "",
    `試験用レール：加速 ${o.rail.acc.toFixed(1)} m/s²、使える長さ ${(o.rail.usable * 100).toFixed(0)} cm → 出せる最高 約 ${km(o.rail.top)}。30 km/h には約 ${o.rail.need.toFixed(0)} m 要るので、このレールでは出せない`,
    `円のコース：今の振幅の上限 ${M_NOW} では約 ${km(o.now)}、仕様の 0.8 なら約 ${km(o.full)} まで`,
    "",
    "30 km/h に要るもの（円のコース）",
    ...o.rows.map(([name, have, need, ok, note]) => `  ${ok ? "○" : "×"} ${name}：今 ${have}、要るのは ${need}　（${note}）`),
  ].join("\n");
}
