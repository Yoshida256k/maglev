// 目標の 30 km/h に、何が足りないかの見通し。試験用レールで測った特性から、円のコース（本番）で出せる速さを見積もる
//   考え方と数字の出どころは docs/30km毎時への道.md。数字を変えたら、そちらも直す

export const GOAL = 30 / 3.6;       // [m/s]
// 試験用レール（計算値。測った結果があれば、そちらを使う）
const RAIL = { KE: 0.30, R: 1.07, mass: 0.30, fric: 0.16, drag: 0, drop: 1.3, usable: 0.399, VDC: 24, iMax: 2.5 };
// 円のコース：第二案の設計値。コイル 60 個・10 区間。KE・R・L は 1 区間（各相 2 個直列、80 回巻き）の値で、KE は推力の見積もり 2.6 N（2.5 A）から
export const RING = { KE: 0.69, R: 0.48, L: 0.38e-3, turns: 80, sections: 10, section: 0.3, cart: 0.1875, mass: 0.5, tau: 0.0375, radius: 0.4775, VDC: 24, iMax: 2.5, mMax: 0.8 };
// 全部直列にし、台車のいないまとまりをリレーで飛ばす形（docs/decisions/013）。70 回巻き、1 周を 5 つに分ける。母線は 30 V で見る
export const SERIES = { turns: 70, groups: 5, VDC: 30 };
const ROLL = [0.005, 0.02];         // 遠心力で押し付けられるローラーの、転がりの抵抗の割合。測っていないので幅で見る
const AIR = 0.003;                  // 空気抵抗 [N/(m/s)²]：断面 約 10 × 4 cm、抵抗係数 1 とした見積もり
const M_NOW = 0.3;                  // 今の振幅の上限（params.h の M_CEIL）
const RELAY = [0.020, 0.005];       // 区間のリレーを、早めに入れる時間と、遅れて切れる時間 [s]

// 速さ v で走り続けるのに要る力 [N]
export function ringForce(v, k, roll) {
  const press = k.mass * v * v / k.radius;
  return { press, force: k.fric + k.drag * v + AIR * v * v + roll * press };
}

// 1 周を相ごとに全部直列にしたとき。k は巻数 80 回・1 区間の値。R・L はまとまり 1 つ分（同じ太さの線なので、R は巻数に、L は巻数の 2 乗に比例）
export function seriesCoil(k, { turns, groups, VDC } = SERIES) {
  const n = turns / k.turns, per = k.sections / groups;
  return { ...k, KE: k.KE * n, R: k.R * per * n, L: k.L * per * n * n, groups, length: k.section * per, VDC };
}
// 同時に使うまとまりの数（最大・平均）。relay = false なら、いつも全部
export function used(v, c, relay = true) {
  if (!relay) return { max: c.groups, mean: c.groups };
  let max = 0, sum = 0;
  for (let i = 0; i < 300; i++) {
    const x = c.length * i / 300, n = Math.floor((x + v * RELAY[0]) / c.length) - Math.floor((x - c.cart - v * RELAY[1]) / c.length) + 1;
    max = Math.max(max, n), sum += n / 300;
  }
  return { max: Math.min(max, c.groups), mean: Math.min(sum, c.groups) };
}
export function seriesNeed(v, c, roll, relay = true) {
  const { press, force } = ringForce(v, c, roll), i = force / (1.5 * c.KE), w = Math.PI * v / c.tau, n = used(v, c, relay);
  const volt = Math.hypot(c.KE * v + c.R * n.max * i + c.drop, w * c.L * n.max * i);
  return { press, force, i, volt, m: volt / (c.VDC / 2), heat: 1.5 * c.R * n.mean * i * i };
}

// 区間を並列につなぎ、リレーで切り替えるとき（要求仕様の形）。どの区間にも同じ電圧がかかり、逆起電力は台車が乗っている分だけなので、
// 台車のいない区間に大きな電流が流れる。1 区間を進む間の平均で、要る力を出す電圧を探す
export function parallelNeed(v, k, roll) {
  const { force } = ringForce(v, k, roll), x = Math.PI * v / k.tau * k.L, z2 = k.R * k.R + x * x, S = k.section, N = 30, at = [];
  for (let n = 0; n < N; n++) {
    const head = S * (n + 0.5) / N, tail = head - k.cart, on = [];
    for (let s = Math.floor((tail - v * RELAY[1]) / S); s * S < head + v * RELAY[0]; s++) on.push(Math.max(0, Math.min(head, (s + 1) * S) - Math.max(tail, s * S)) / k.cart);
    at.push(on);
  }
  // 推力は電圧の 1 次式：Σ 1.5 KE c (V − c KE v) R / |Z|²
  let a = 0, b = 0;
  for (const on of at) for (const c of on) a += 1.5 * k.KE * c * k.R / z2 / N, b += 1.5 * k.KE * c * c * k.KE * v * k.R / z2 / N;
  const volt = (force + b) / a;
  let coil = 0, inv = 0, heat = 0;
  for (const on of at) {
    const is = on.map((c) => (volt - c * k.KE * v) / Math.sqrt(z2));
    coil = Math.max(coil, ...is.map(Math.abs)), inv = Math.max(inv, Math.abs(is.reduce((p, q) => p + q, 0)));
    heat += is.reduce((p, q) => p + 1.5 * k.R * q * q, 0) / N;
  }
  return { force, m: (volt + k.drop) / (k.VDC / 2), coil, inv, heat };
}

// ok を満たす、一番の速さ [m/s]
const top = (ok) => { let v = 0; while (v < 20 && ok(v + 0.01)) v += 0.01; return v; };

// m：自動校正の summary（なければ計算値）
export function outlook(m = null) {
  const q = m?.measured, r = { ...RAIL, ...(q ? { KE: q.KE, fric: q.friction_N, drag: q.drag_N_per_mps, drop: q.V_DROP, mass: m.input.mass_kg, R: m.input.R_COIL, VDC: m.input.VDC, iMax: m.params?.I_COIL_MAX ?? RAIL.iMax } : {}) };
  const mRail = m?.params?.M_ABS ?? M_NOW, iRail = Math.min(r.iMax, Math.max(0, (mRail * r.VDC / 2 - r.drop) / r.R)), acc = Math.max(0, 1.5 * r.KE * iRail - r.fric) / r.mass;
  const usable = m?.params ? (m.params.L_RAIL_MM - m.params.L_CART_MM - 2 * m.params.END_MM) * 1e-3 : r.usable;
  // 磁石やすき間が計算とどれだけ違うかは、本番のコースにも同じ割合で効くとみなす。摩擦は重さに比例するとみなす
  const scale = r.KE / RAIL.KE, k = { ...RING, KE: RING.KE * scale, drop: r.drop, fric: r.fric * RING.mass / r.mass, drag: r.drag }, c = seriesCoil(k);
  const [lo, hi] = ROLL.map((x) => seriesNeed(GOAL, c, x)), old = ROLL.map((x) => parallelNeed(GOAL, k, x)), force = 1.5 * c.KE * c.iMax;
  const accRing = Math.max(0, force - hi.force) / k.mass, dist = accRing > 0 ? GOAL * GOAL / 2 / accRing : Infinity;
  const topSeries = (mMax) => top((v) => { const n = seriesNeed(v, c, ROLL[1]); return n.i <= c.iMax && n.m <= mMax; }), bare = ROLL.map((x) => seriesNeed(GOAL, c, x, false));
  const span = (a, b, d = 1) => `${a.toFixed(d)}〜${b.toFixed(d)}`;
  return { measured: !!q, sim: !!m?.sim, scale, rail: { acc, top: Math.sqrt(acc * usable), need: acc > 0 ? GOAL * GOAL / 2 / acc : Infinity, usable, current: iRail }, k, c, old: old[1], hi,
    now: top((v) => { const n = parallelNeed(v, k, ROLL[1]); return n.coil <= k.iMax && n.m <= M_NOW; }), series: topSeries(M_NOW), full: topSeries(RING.mMax),
    rows: [
      ["振幅の上限", `${M_NOW}（今のプログラム）`, span(lo.m, hi.m, 2), M_NOW >= hi.m, "上げるのは、実機で電流と温度を測り、了承を得てから"],
      ["振幅の上限（仕様の 0.8）", `${RING.mMax}`, span(lo.m, hi.m, 2), RING.mMax >= hi.m, `母線 ${c.VDC} V で。リレーを使わないと ${span(bare[0].m, bare[1].m, 2)}（48 V にすると ${span(bare[0].volt / 24, bare[1].volt / 24, 2)}）`],
      [`推力（${c.iMax} A）`, `${force.toFixed(2)} N`, `${span(lo.force, hi.force, 2)} N`, force >= hi.force, `遠心力 ${lo.press.toFixed(0)} N で壁に押し付けられるローラーの抵抗しだい。測っていない`],
      ["コイルとインバーターの電流", `${c.iMax} A まで`, `${span(lo.i, hi.i)} A`, c.iMax >= hi.i, `コイルの熱は 1 周で ${span(lo.heat, hi.heat, 0)} W`],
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
    `円のコース（要求仕様の形：10 区間を並列、リレーで切り替え）：約 ${km(o.now)} まで。30 km/h では、台車のいない区間に ${o.old.coil.toFixed(1)} A（上限 ${o.k.iMax} A）、インバーターに ${o.old.inv.toFixed(0)} A 流れてしまう`,
    `円のコース（決定 013：全部直列、${SERIES.turns} 回、台車のいない所をリレーで飛ばす、${SERIES.VDC} V）：今の振幅の上限 ${M_NOW} では約 ${km(o.series)}、仕様の ${RING.mMax} なら約 ${km(o.full)} まで`,
    "",
    "30 km/h に要るもの（円のコース、決定 013 の形）",
    ...o.rows.map(([name, have, need, ok, note]) => `  ${ok ? "○" : "×"} ${name}：今 ${have}、要るのは ${need}　（${note}）`),
  ].join("\n");
}
