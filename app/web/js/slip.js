// 脱調（台車が磁界に置いていかれること）の見込み。位置を見ない運転を、動かす前に計算してみる。画面には触らない
//   台車の動き方は firmware/s3/src/cart/sim.cpp の step()、磁界の動かし方は src/ground の openloop.cpp・inverter.cpp（moveStep、S_RUN）と同じ
//   台車の値は実測ではなく計算値。測ったら、ここを直す（直線の値は、模擬の台車にも SIM CART で送る）

// 最初の試験用レールの台車：逆起電力 [V/(m/s)]、重さ [kg]、摩擦 [N]、引っかかりの倍率、IGBT とダイオードで減る電圧 [V]（仮）
// 丸磁石だけのテスト用の台車（推進用は 2 枚重ね。decisions/011）の値。角形の磁石の台車にしたら ke 0.41・kg 0.32・fric 0.14 と、その COG に替える
export const RAIL_CART = { ke: 0.3, kg: 0.3, fric: 0.16, cog: 1, drop: 1.3 };
// 円のコース：模擬の台車の値（sim.cpp の CIRCLE と、最初の値）。r・l はまとまり 1 つ分（全部直列なので、使う数を掛ける）
export const RING_CART = { ke: 0.6, kg: 0.5, fric: 0.15, cog: 0, drop: 0, tau: 37.5, r: 0.84, l: 0.58 };

// 床の磁石に、前後に引っかかる力 [mN]（cad/test_rail/forces.py --disc 2 --cog の出力。sim.cpp と同じ表）。i 番目は、台車の中心がレールの始まりから 229 × i ÷ 76 mm のとき
export const COG = [
  19, 13, 12, 14, 18, 20, 20, 15, 5, -8, -14, -16, -12, -7, -8, -13, -18, -11, 13,
  58, 122, 192, 246, 227, 44, -254, -320, -202, 28, 232, 337, 220, -139, -279, -244, -169, -91, -30,
  20, 72, 138, 213, 262, 234, 96, -108, -254, -226, -32, 187, 268, 163, -41, -213, -271, -238, -164,
  -96, -56, -35, -28, -24, -20, -16, -9, 1, 9, 11, 11, 5, 3, 6, 19, 31, 34, 30,
];
const cogForce = (mm) => {
  const p = Math.max(mm, 0) * COG.length / 229, i = Math.floor(p) % COG.length, u = p - Math.floor(p);
  return (COG[i] * (1 - u) + COG[(i + 1) % COG.length] * u) * 1e-3;
};

const SUB = 5, H = 1e-3 / SUB;         // sim.cpp と同じ、1 ms を 5 つに分けた計算
const PULL_MAX = 2000;                 // 引き寄せを待つ計算は、ここまで（揺れは収まっている）[ms]
const T_MAX = 40000;                   // 1 回の計算で追う時間の上限 [ms]。引っかかりは 229 mm ごとの繰り返しなので、長い移動も途中までで分かる
const RUN_S = 15;                      // 周波数を上げきるまでを、長くてもこの時間に縮めて計算する [s]（実際より厳しめになる）
const CHUNK = 1500;                    // 一度に進める時間 [ms]。続きは、画面のほかの処理をはさんでから
const toward = (v, to, d) => (v < to ? Math.min(v + d, to) : Math.max(v - d, to));

// 振幅の上限（motion.cpp の zLimit と、M_ABS）
function mLimit(c, hz) {
  const x = 2 * Math.PI * hz * c.l * 1e-3, r = c.iMax * c.r + c.vDrop;
  return Math.min(c.mAbs, Math.hypot(r, c.iMax * x) / (c.vdc / 2));
}

// センサーなしの移動（INV MOVE）の磁界。1 ms ずつ進め、[位置 mm, 振幅, 動き始めたか, 終わったか] を返す
function moveField(c) {
  let pos = c.from, from = c.from, to = c.to, vel = 0, wait = 0, m = 0, left = c.legs, phase = "pull";
  const pull = Math.min(c.tPull, PULL_MAX);
  return () => {
    const top = Math.min(c.m, mLimit(c, Math.abs(vel) * 1000 / (2 * c.tau)));
    m = Math.min(toward(m, top, c.rampM * 1e-3), top);
    if (phase === "go") {
      const e = (to - pos) * 1e-3;
      const goal = Math.sign(e) * Math.min(c.v, Math.sqrt(2 * 0.9 * c.acc * Math.abs(e)));
      vel = toward(vel, goal, c.acc * 1e-3);
      pos += vel;
      if (Math.abs(to - pos) < 0.1 && Math.abs(vel) < 0.02) { pos = to; vel = wait = 0; phase = "settle"; }
    } else if (phase === "settle" || m >= top) {
      if (++wait >= pull) {
        wait = 0;
        if (phase === "settle") { if (!--left) return [pos, m, true, true]; [from, to] = [to, from]; }
        phase = "go";
      }
    }
    return [pos, m, phase !== "pull", false];
  };
}

// 周波数で回す（INV RUN）の磁界。周波数と振幅を同時に上げる。最後は、上がりきってから 0.5 秒
function runField(c) {
  const ramp = Math.max(c.ramp, c.f / RUN_S);
  let f = 0, m = 0, pos = 0, hold = 0;
  return () => {
    f = Math.min(f + ramp * 1e-3, c.f);
    const top = Math.min(c.m, mLimit(c, f));
    m = Math.min(toward(m, top, c.rampM * 1e-3), top);
    pos += f * 2 * c.tau * 1e-3;
    return [pos, m, true, f >= c.f && m >= top && ++hold > 500];
  };
}

// 台車を動かしてみる。返す値は { lag：磁界からの遅れの最大 [mm], slip：脱調したか }。時間のかかる計算なので、CHUNK ごとに yield する
//   bad：悪い条件（推力 2 割減、摩擦と引っかかり 5 割増し、置いた位置が 1/4 波ずれている）
function* ride(c, bad) {
  const real = c.real, ke = real.ke * (bad ? 0.8 : 1), more = bad ? 1.5 : 1, wave = 2 * real.tau;
  const field = c.f ? runField(c) : moveField(c), start = c.f ? 0 : c.from;
  let x = start - (bad && !c.f ? real.tau / 2 : 0), v = 0, iq = 0, id = 0, lag = 0;
  const L = real.l * 1e-3, k1 = H / L, half = c.vdc / 2, W = Math.PI / (real.tau * 1e-3);
  for (let t = 1; t <= T_MAX; t++) {
    const [pos, m, going, done] = field(), fc = real.cog * more * cogForce(x - c.cart / 2), V = m * half;
    // 磁界と台車の電気角の差。電気角は設定の磁極の間隔で、台車は本当の間隔で決まる
    const turn = (pos - start) / (2 * c.tau);
    for (let k = 0; k < SUB; k++) {
      const a = (turn - (x - start) / wave - 0.25) * 2 * Math.PI, w = W * v;
      const den = 1 / (1 + (real.r + real.drop / Math.max(Math.hypot(iq, id), 0.02)) * k1);
      const q = (iq + k1 * (V * Math.cos(a) - ke * v - w * L * id)) * den;
      id = (id + k1 * (V * Math.sin(a) + w * L * iq)) * den;
      iq = q;
      const df = (real.fric * more + 0.02 * v * v) / real.kg * H, vn = v + (1.5 * ke * iq + fc) / real.kg * H;
      v = vn > df ? vn - df : vn < -df ? vn + df : 0;
      x += v * H * 1000;
    }
    if (going) lag = Math.max(lag, Math.abs(turn * wave - (x - start)));                 // 引き寄せている間は数えない
    if (lag >= real.tau) return { lag, slip: true };       // 半波遅れると、後ろの波につかまる
    if (done) break;
    if (t % CHUNK === 0) yield;
  }
  return { lag, slip: false };
}

// 止まっているときの推力の上限 [N]
function force(c) {
  const i = (Math.min(c.m, mLimit(c, 0)) * c.vdc / 2 - c.real.drop) / c.real.r;
  return 1.5 * c.real.ke * Math.max(i, 0);
}

const ACCS = [5, 4, 3, 2.5, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.05];
const RAMPS = [500, 200, 100, 50, 30, 20, 15, 10, 7, 5, 3, 2, 1, 0.5, 0.2, 0.1];
const HZ = [200, 150, 100, 70, 50, 30, 20, 15, 12, 10, 8, 7, 6, 5, 4, 3, 2, 1];
const QUIT = Symbol("quit");

// 計算 1 回。cancelled() が true になったら、やめる（QUIT を投げる）
async function follows(c, bad, cancelled) {
  for (const g = ride(c, bad); ;) {
    const r = g.next();
    await new Promise((f) => setTimeout(f, 0));
    if (cancelled()) throw QUIT;
    if (r.done) return r.value;
  }
}

// 見込み。c：{ from, to, legs, v [m/s], acc, tPull（移動） または f, ramp（周波数で回す）, m, rampM, tau, vdc, r, l, vDrop, iMax, mAbs, cart（台車の長さ）, real（本当の台車とコイル） }
//   show({ level, lag, limit, fix }) を、判定が出たときと、直し方が見つかったときに呼ぶ
//   level："ok"（余裕あり）| "edge"（ぎりぎり）| "slip"（脱調しそう）| "stuck"（動かない）。fix：undefined（探している）| null（見つからない）| 余裕ありになる値
export async function forecast(c, show, cancelled = () => false) {
  c = { ...c, legs: Math.min(c.legs || 1, 2) };              // 往復は 1 回分で足りる
  try {
    const stuck = force(c) <= c.real.fric, now = stuck ? { lag: 0, slip: true } : await follows(c, false, cancelled);
    const r = { level: stuck ? "stuck" : now.slip ? "slip" : (await follows(c, true, cancelled)).slip ? "edge" : "ok", lag: now.lag, limit: c.real.tau };
    show(r);
    if (r.level !== "ok") show({ ...r, fix: await findFix(c, stuck, async (o) => !(await follows({ ...c, ...o }, true, cancelled)).slip) });
  } catch (e) {
    if (e !== QUIT) throw e;
  }
}

// 余裕ありになる値を探す：加速だけ、強さだけ、両方の順。周波数で回すときは、最後に周波数も下げてみる
async function findFix(c, stuck, ok) {
  // ゆっくりにするほど楽になるので、二分探索で一番速い値を探す。元の 1/6 より遅いと実用にならないので、直し方にしない
  const slowest = async (key, list, o = {}) => {
    const s = list.filter((a) => a < c[key] && a >= c[key] / 6 && !(key === "ramp" && a < c.f / RUN_S));
    let lo = 0, hi = s.length;
    while (lo < hi) { const k = (lo + hi) >> 1; if (await ok({ ...o, [key]: s[k] })) hi = k; else lo = k + 1; }
    return s[lo] && { ...o, [key]: s[lo] };
  };
  const key = c.f ? "ramp" : "acc", list = c.f ? RAMPS : ACCS;
  let r = stuck ? null : await slowest(key, list);
  const top = Math.floor(c.mAbs * 20 + 1e-6) / 20;
  for (let k = Math.floor(c.m * 20 + 1e-6) + 1; !r && k <= Math.round(top * 20); k++) {
    const m = k / 20;
    if (force({ ...c, m }) > force(c) && await ok({ m })) r = { m };
  }
  if (!r && force({ ...c, m: top }) > force(c)) r = await slowest(key, list, { m: top });
  return r || (c.f && await slowest("f", HZ)) || null;
}
