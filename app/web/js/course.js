// コース図：コイル・区間・台車の位置・目標を描く。円（上が 0 mm、時計回りが「前」）と、直線のレールを横から見た図（左が 0 mm、右が「前」）
import { coilWave, createField, COIL_R } from "./field.js";

const NS = "http://www.w3.org/2000/svg";
const C = 160, R = 118;            // 円の中心と半径（viewBox は 320 × 320）
const X0 = 30, W = 740;             // 直線の左端・長さ（viewBox は 800 × 262）
const YC = 138, YR = 158, YS = 204; // 直線の高さ：台車の中心・レールの上面・区間の帯
const ARROW = 74;                   // 上限の電流のときの矢印の長さ

export function createCourse(svg, canvas, onPick) {
  let track = 3000, nSec = 0, secs = [], coils = [], secLen = 300, line = false, key = "";
  const field = createField(canvas);
  const el = (tag, cls, parent = svg) => {
    const e = document.createElementNS(NS, tag);
    e.setAttribute("class", cls);
    parent.append(e);
    return e;
  };
  const ring = el("g", "c-ring"), limits = el("g", "c-limits"), marks = el("g", "c-marks"), rail = el("g", "c-rail");
  const est = el("path", "c-est"), cart = el("path", "c-cart"), head = el("circle", "c-head"), power = el("g", "c-power"), target = el("path", "c-target");
  const mid = el("text", "c-mid"), sub = el("text", "c-sub");
  head.setAttribute("r", 9);

  const px = (mm) => X0 + (mm / track) * W;
  const at = (mm, r = R) => {
    const a = (mm / track) * 2 * Math.PI;
    return [C + r * Math.sin(a), C - r * Math.cos(a)];
  };
  const arc = (from, to) => {
    if (line) return `M${px(from).toFixed(1)} ${YS} H${px(to).toFixed(1)}`;
    const [x0, y0] = at(from), [x1, y1] = at(to);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${to - from > track / 2 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  // c: { line（直線か）, len（長さ）, sec（1 区間の長さ）, coils（コイルの数）, lo・hi（直線で、先頭が動いてよい範囲） }
  function layout(c) {
    if (JSON.stringify(c) === key) return;
    key = JSON.stringify(c);
    line = c.line; track = c.len; secLen = c.sec; nSec = Math.max(1, Math.ceil(c.len / c.sec - 1e-6));
    svg.setAttribute("viewBox", line ? "0 0 800 262" : "0 0 320 320");
    svg.classList.toggle("line", line);
    for (const g of [ring, marks, limits, rail, power]) g.replaceChildren();
    canvas.hidden = !line;
    target.setAttribute("d", line ? `M0 42 l-10 -17 h20 z M-1 38 V${YS - 9} h2 V38 z` : `M${C} ${C - R - 13} l-8 -14 h16 z`);
    for (const [t, y] of [[mid, C], [sub, C + 24]]) { t.setAttribute("x", C); t.setAttribute("y", y); t.toggleAttribute("hidden", line); }
    if (line) return layoutLine(c);
    const n = nSec;
    const w = track / n, gap = Math.min(w * 0.04, track * 0.004);
    // 1 区間だけのときは始点と終点が重なって描けないので、半分ずつに分ける
    secs = Array.from({ length: n }, (_, i) => {
      const p = el("path", "c-sec", ring);
      p.setAttribute("d", n > 1 ? arc(i * w + gap, (i + 1) * w - gap) : `${arc(0, track / 2)} ${arc(track / 2, track)}`);
      const t = el("text", "c-no", marks), [x, y] = at((i + 0.5) * w, R - 33);
      t.setAttribute("x", x); t.setAttribute("y", y); t.textContent = i + 1;
      return p;
    });
    const zero = el("text", "c-zero", marks);
    zero.setAttribute("x", C); zero.setAttribute("y", 12); zero.textContent = "0 mm";
    const rc = R - 16, r = Math.min(4.2, (Math.PI * rc) / c.coils * 0.8);   // コイルは区間の輪の内側に並べる
    coils = Array.from({ length: c.coils }, (_, i) => {
      const mm = (i + 0.5) * track / c.coils, [x, y] = at(mm, rc), e = el("circle", "c-coil", power);
      e.setAttribute("cx", x.toFixed(2)); e.setAttribute("cy", y.toFixed(2)); e.setAttribute("r", r.toFixed(1));
      return { e, mm };
    });
  }

  function layoutLine(c) {
    secs = Array.from({ length: nSec }, (_, i) => {
      const p = el("path", "c-sec", ring), a = i * c.sec, b = Math.min(track, a + c.sec), g = (track / W) * 2;
      p.setAttribute("d", arc(a + (i ? g : 0), b - (b < track ? g : 0)));
      return p;
    });
    for (const [a, b] of [[0, c.lo], [c.hi, track]]) if (b > a) el("path", "c-stop", limits).setAttribute("d", `M${px(a)} ${YS - 9} H${px(b)} V${YS + 9} H${px(a)} z`);
    const step = [50, 100, 200, 500].find((s) => track / s <= 12) || 1000;
    for (let mm = 0; mm <= track; mm += step) {
      const t = el("text", "c-no", marks);
      t.setAttribute("x", px(mm)); t.setAttribute("y", YS + 27); t.textContent = mm;
      el("path", "c-tick", marks).setAttribute("d", `M${px(mm)} ${YS + 10} v6`);
    }
    for (const [x, s] of [[X0 + 30, "← 後"], [X0 + W - 30, "前 →"]]) { const t = el("text", "c-way", marks); t.setAttribute("x", x); t.setAttribute("y", YS + 48); t.textContent = s; }
    // コイル：巻線の断面 2 か所と、相の名前。矢印は、上の面から出る（N）・入る（S）磁界
    const s = W / track, rr = COIL_R * s;
    el("path", "c-top", rail).setAttribute("d", `M${X0} ${YR} H${X0 + W}`);
    coils = Array.from({ length: c.coils }, (_, i) => {
      const mm = (i + 0.5) * track / c.coils, x = px(mm), w = 9 * s;
      el("path", "c-wire", rail).setAttribute("d", [x - rr, x + rr].map((v) => `M${(v - w / 2).toFixed(1)} ${YR + 4} h${w.toFixed(1)} v26 h${-w.toFixed(1)} z`).join(" "));
      const n = el("text", "c-phase", rail);
      n.setAttribute("x", x); n.setAttribute("y", YR + 18); n.textContent = "UVW"[i % 3];
      const e = el("path", "c-coil", power), t = el("text", "c-pole", power);
      t.setAttribute("x", x);
      return { e, t, mm, x };
    });
    lines(-1);
  }
  // 磁界の図の準備。電流が流れる区間（ビット）が変わったときだけ、やり直す
  let fed = 0;
  function lines(on) {
    fed = on;
    field.layout({ w: 800, h: YS - 12, xs: coils.map((k) => k.x), live: coils.map((k) => !!(on & bit(k))), y: YR + 17, r: COIL_R * W / track, face: YR, top: YR - 12 });
  }
  const bit = (k) => 1 << Math.min(nSec - 1, Math.floor(k.mm / secLen));

  // コイルの電流。p: { amp（電流のピーク ÷ 上限）, deg（電気角）, on（電流が通る区間のビット）, lines（磁力線で描く） }。符号は、＋ が上（台車の側）が N
  function drawCoils(p) {
    const wave = [0, 1, 2].map((i) => p.amp * coilWave(i, p.deg));
    let on = 0;
    coils.forEach((k, i) => {
      const live = p.on & bit(k), v = live ? wave[i % 3] : 0, a = Math.min(Math.abs(v), 1.2);
      on |= live;
      const pole = a < 0.04 ? "" : v > 0 ? "n" : "s";
      if (k.pole !== pole) { k.e.setAttribute("class", `c-coil ${pole}`); if (k.t) { k.t.textContent = pole.toUpperCase(); k.t.setAttribute("class", `c-pole ${pole}`); } k.pole = pole; }
      k.e.dataset.v = v.toFixed(2);
      if (!line) return k.e.style.setProperty("--a", Math.min(a, 1).toFixed(2));
      if (!pole) return k.e.setAttribute("d", "");
      const y0 = YR - 4, y1 = y0 - Math.max(a * ARROW, 16), [tip, tail] = v > 0 ? [y1, y0] : [y0, y1], d = v > 0 ? 1 : -1;
      k.e.setAttribute("d", `M${k.x - 2.5} ${tail} V${tip + 11 * d} h-6 L${k.x} ${tip} l8.5 ${11 * d} h-6 V${tail} z`);
      k.t.setAttribute("y", y1 - 14);
    });
    if (!line) return;
    if (on && p.amp && on !== fed) lines(on);
    field.draw(on ? wave : [0, 0, 0], p.lines);
  }

  // s: { x, len（台車の長さ）, ok（位置が使えるか）, on（電流が通る区間のビット）, target（null = なし）, est（センサーなしの推定の位置。null = なし）, mid, sub }
  function draw(s) {
    secs.forEach((p, i) => p.classList.toggle("on", !!(s.on & (1 << i))));
    for (const e of [cart, head]) e.classList.toggle("lost", !s.ok);
    const len = line ? s.len : Math.min(s.len, track * 0.49), hold = (x) => (line ? Math.min(Math.max(x, 0), track) : x);
    cart.setAttribute("d", line ? `M${px(hold(s.x - len)).toFixed(1)} ${YC} H${px(hold(s.x)).toFixed(1)}` : arc(s.x - len, s.x));
    est.toggleAttribute("hidden", s.est === null);
    if (s.est !== null) est.setAttribute("d", line ? `M${px(hold(s.est - len))} ${YC - 13} H${px(hold(s.est))} V${YC + 13} H${px(hold(s.est - len))} z` : "");
    const [hx, hy] = line ? [px(hold(s.x)), YC] : at(s.x);
    head.setAttribute("cx", hx); head.setAttribute("cy", hy);
    target.toggleAttribute("hidden", s.target === null);
    if (s.target !== null) target.setAttribute("transform", line ? `translate(${px(s.target)} 0)` : `rotate(${(s.target / track) * 360} ${C} ${C})`);
    mid.textContent = s.mid; sub.textContent = s.sub;
  }

  svg.addEventListener("click", (e) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    if (line) return void (p.x >= X0 - 10 && p.x <= X0 + W + 10 && onPick(Math.round(((p.x - X0) / W) * track / 5) * 5));
    const dx = p.x - C, dy = p.y - C;
    if (Math.hypot(dx, dy) < R * 0.6) return;       // 真ん中は角度が決まりにくいので使わない
    const mm = ((Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1) * track;
    onPick(Math.round(mm / 10) * 10 % track);
  });

  layout({ line: false, len: 3000, sec: 300, coils: 60 });
  addEventListener("resize", field.redraw);
  return { layout, draw, drawCoils };
}
