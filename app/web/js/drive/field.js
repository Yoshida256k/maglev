// コイルの電流と磁界。電流は測っていないので、地上のボードの強さ m と設定（抵抗など）からの計算値
const RAD = Math.PI / 180;
export const MT_PER_A = 1.4;          // 最初の試験用レールで、コイルの真ん中・レールの上面の磁束密度 [mT/A]（70 回。cad/test_rail/forces.py の coil_b）
export const COIL_R = 30;             // 同じコイルの、巻線の平均の半径 [mm]
// これより速いときは、同じ向きにゆっくり描く（赤と青の速い点滅を避ける）
const SHOW_HZ = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.5 : 3;
const HOLD_MS = 300;                  // 返事がこれより遅れたら、動かすのをやめる
const wrap = (d) => d - 360 * Math.round(d / 360);

// コイルの間隔：コイル 3 個に磁極 4 個（docs/設計.md 4 章）
export const coilCount = (len, tau) => Math.max(1, Math.round(len / (tau * 4 / 3)));

// i 番目のコイルの電流（最大を 1 として）。並びは U V W U V W …
// 「前」で磁界が前へ進む配線（V と W の線を入れ替える。docs/decisions/010）。磁極の間隔から、隣のコイルは電気角で 240° 遅れる（= 120° 進む）
export const coilWave = (i, deg) => Math.sin((deg + 120 * (i % 3)) * RAD);

// 電流のピーク [A] と、電圧からの遅れ [°]。地上のプログラムの motion::zLimit を逆に解いたもの
//   d：INV STATUS の値、val(名前, 既定)：パラメータ。over：減る電圧・逆起電力を測っていないので、実際はこれより小さい見込み
export function coilCurrent(d, val) {
  const none = { amp: 0, lag: 0, over: false }, m = +d.m || 0;
  if (d.sd !== "1" || !m) return none;
  const run = ["SYNC", "GOTO", "STOPPING"].includes(d.state), ke = val("KE", 0), drop = val("V_DROP", 0);
  const u = m * val("VDC", 24) / 2 - (run ? ke * (+d.v || 0) : 0);
  const r = val("R_COIL", 1.07), x = 2 * Math.PI * Math.abs(+d.f || 0) * val("L_COIL", 1.2) * 1e-3, z2 = r * r + x * x;
  if (Math.abs(u) <= drop) return none;
  const i = (-r * drop + Math.sqrt(r * r * drop * drop + z2 * (u * u - drop * drop))) / z2;
  return { amp: Math.sign(u) * i, lag: Math.atan2(i * x, i * r + drop) / RAD, over: !drop || (run && !ke) };
}

// 描くときの電気角。返事の合間は周波数で進める
export function createSpin() {
  let deg = 0, at = 0, hz = 0, rate = 1, on = false;
  const now = (t) => deg + 360 * hz * rate * Math.min(t - at, HOLD_MS) / 1000;
  return {
    // 返事が来たとき。d.f は、RUN のときだけ向きの印がない
    sync(d, lag, t) {
      const f = (+d.f || 0) * (["RUN", "RAMPDOWN"].includes(d.state) && d.dir === "REV" ? -1 : 1);
      const to = (+d.theta || 0) - lag * Math.sign(f || 1), was = now(t);
      rate = Math.abs(f) > SHOW_HZ ? SHOW_HZ / Math.abs(f) : 1;
      const err = wrap(to - was);
      // 合わせ直しは少しずつ（通信の遅れのばらつきで、がたつかないように）。ゆっくり描いている間は合わせない
      deg = !on || (rate === 1 && (Math.abs(err) > 90 || !f)) ? to : rate === 1 ? was + 0.3 * err : was;
      at = t; hz = f; on = d.sd === "1";
    },
    at: now,
    get rate() { return rate; },
    moving: (t) => on && hz !== 0 && t - at < HOLD_MS,
  };
}

// 磁界の図。直線のレールを横から見た図に、コイルを「2 本の線」とみなして描く（形は目安）
//   3 相それぞれの分を先に計算しておき、描くたびに電流を掛けて足す。横の傾きが上下の磁界（カラー）、等高線が磁力線になる
const STEP = 6, LINES = 16;            // 目の細かさと、上限の電流のときに 1 個のコイルを通る線の数の目安
export function createField(canvas) {
  const g = canvas.getContext("2d");
  const small = document.createElement("canvas"), sg = small.getContext("2d");   // カラーは目の細かさのまま塗り、ぼかしながら広げる
  let img = null, ref = 1, poles = [];
  let nx = 0, ny = 0, base = [], sum = null, unit = 1, mids = new Set(), top = 0, W = 0, H = 0, last = null;

  // c: { w, h（描く範囲）, xs（コイルの中心）, live（電流が流れるか）, y（コイルの高さ）, r（コイルの半径）, face（レールの上面）, top（矢じりを付ける下の限り） }。長さは図の座標
  function layout(c) {
    W = c.w; H = c.h; top = c.top;
    nx = Math.ceil(W / STEP) + 1; ny = Math.ceil(H / STEP) + 1;
    base = [0, 1, 2].map(() => new Float32Array(nx * ny));
    sum = new Float32Array(nx * ny);
    const near = (c.r * 0.2) ** 2, r2 = (x, y) => Math.max(x * x + y * y, near);
    c.xs.forEach((cx, k) => {
      if (!c.live[k]) return;
      const b = base[k % 3];
      for (let j = 0, p = 0; j < ny; j++) for (let i = 0; i < nx; i++, p++) {
        const x = i * STEP - cx, y = j * STEP - c.y;
        b[p] += Math.log(r2(x + c.r, y) / r2(x - c.r, y)) / 2;
      }
    });
    unit = Math.log(2 / 0.2) * 2 / LINES;
    mids = new Set(c.xs.slice(1).map((x, k) => Math.floor((x + c.xs[k]) / 2 / STEP)));   // 矢じりを付ける所（コイルとコイルの間）
    small.width = nx; small.height = ny;
    img = sg.createImageData(nx, ny);
    ref = 2 * c.r / (c.r ** 2 + (c.y - c.face) ** 2);     // コイル 1 個に上限の電流を流したときの、真上（レールの上面）の強さ
    const css = getComputedStyle(canvas);
    poles = ["--pole-n", "--pole-s"].map((v) => { const n = parseInt(css.getPropertyValue(v).trim().slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; });
    last = null;
  }

  // カラー：上向き（N）を赤、下向き（S）を青で、強いほど濃く塗る
  function paintColor() {
    const d = img.data, k = unit / (2 * STEP * ref);
    for (let j = 0, p = 0; j < ny; j++) for (let i = 0; i < nx; i++, p++) {
      const up = (sum[i < nx - 1 ? p + 1 : p] - sum[i ? p - 1 : p]) * k, [r, gr, b] = poles[up > 0 ? 0 : 1];
      d[p * 4] = r; d[p * 4 + 1] = gr; d[p * 4 + 2] = b;
      d[p * 4 + 3] = 235 * Math.min(1, Math.abs(up)) ** 0.6;   // 弱い所（台車の高さ）も見えるように、強さの 0.6 乗
    }
    sg.putImageData(img, 0, 0);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    g.drawImage(small, -STEP / 2, -STEP / 2, nx * STEP, ny * STEP);
    g.globalCompositeOperation = "destination-in";
    for (const [x, y, a, b] of [[W, 0, 30 / W, 30 / W], [0, H, 60 / H, 14 / H]]) {   // 端をぼかす（左右、上下）
      const fade = g.createLinearGradient(0, 0, x, y);
      [[0, 0], [a, 1], [1 - b, 1], [1, 0]].forEach(([t, v]) => fade.addColorStop(t, `rgba(0,0,0,${v})`));
      g.fillStyle = fade; g.fillRect(0, 0, W, H);
    }
    g.globalCompositeOperation = "source-over";
  }

  // i3：U・V・W の電流（上限を 1 として）、lines：磁力線で描く（ふだんはカラー）
  function draw(i3, lines) {
    const px = canvas.clientWidth * devicePixelRatio, s = px / W;
    if (!px || !sum) return;
    const key = [px, lines, ...i3.map((v) => v.toFixed(3))].join();
    if (key === last) return;
    last = key;
    if (canvas.width !== Math.round(px)) { canvas.width = Math.round(px); canvas.height = Math.round(H * s); }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (Math.max(...i3.map(Math.abs)) < 0.02) return;
    g.setTransform(s, 0, 0, s, 0, 0);
    const [a, b, c] = base, [u, v, w] = i3;
    for (let p = 0; p < sum.length; p++) sum[p] = (u * a[p] + v * b[p] + w * c[p]) / unit - 0.5;   // 整数の所に線を引く
    if (!lines) return paintColor();
    const paths = [new Path2D(), new Path2D(), new Path2D()], heads = new Path2D();
    const X = new Float32Array(4), Y = new Float32Array(4);
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const p = j * nx + i, q0 = sum[p], q1 = sum[p + 1], q2 = sum[p + nx + 1], q3 = sum[p + nx];
      const lo = Math.ceil(Math.min(q0, q1, q2, q3)), hi = Math.floor(Math.max(q0, q1, q2, q3));
      if (hi < lo) continue;
      const bx = (q2 + q3 - q0 - q1) / 2, by = (q0 + q3 - q1 - q2) / 2;   // 磁界の向き（図の座標。上がマイナス）
      const path = paths[Math.min(2, Math.floor(Math.hypot(bx, by) * 5))];   // 強いほど濃く
      const x0 = i * STEP, y0 = j * STEP;
      for (let l = Math.max(lo, -30); l <= Math.min(hi, 30); l++) {
        let n = 0;
        if (q0 < l !== q1 < l) X[n] = x0 + STEP * (l - q0) / (q1 - q0), Y[n++] = y0;
        if (q1 < l !== q2 < l) X[n] = x0 + STEP, Y[n++] = y0 + STEP * (l - q1) / (q2 - q1);
        if (q3 < l !== q2 < l) X[n] = x0 + STEP * (l - q3) / (q2 - q3), Y[n++] = y0 + STEP;
        if (q0 < l !== q3 < l) X[n] = x0, Y[n++] = y0 + STEP * (l - q0) / (q3 - q0);
        for (let k = 0; k + 1 < n; k += 2) { path.moveTo(X[k], Y[k]); path.lineTo(X[k + 1], Y[k + 1]); }
        if (n === 2 && top > y0 && mids.has(i) && Math.abs(bx) > Math.abs(by)) {
          const h = Math.hypot(bx, by) || 1, ex = bx / h, ey = by / h, mx = (X[0] + X[1]) / 2, my = (Y[0] + Y[1]) / 2;
          heads.moveTo(mx + 7 * ex, my + 7 * ey);
          heads.lineTo(mx - 5 * ex - 5 * ey, my - 5 * ey + 5 * ex);
          heads.lineTo(mx - 5 * ex + 5 * ey, my - 5 * ey - 5 * ex);
        }
      }
    }
    g.lineWidth = Math.max(1.4, 1 / s * devicePixelRatio);
    g.strokeStyle = g.fillStyle = "#dfe2e7";
    paths.forEach((p, k) => { g.globalAlpha = [0.3, 0.55, 0.85][k]; g.stroke(p); });
    g.globalAlpha = 0.8;
    g.fill(heads);
  }
  return { layout, draw, redraw: () => { last = null; } };
}
