// コース図：区間・台車の位置・目標を描く。円（上が 0 mm、時計回りが「前」）と、直線のレール（左が 0 mm、右が「前」）
const NS = "http://www.w3.org/2000/svg";
const C = 160, R = 118;            // 円の中心と半径（viewBox は 320 × 320）
const X0 = 30, W = 740, Y = 62;     // 直線の左端・長さ・高さ（viewBox は 800 × 130）

export function createCourse(svg, onPick) {
  let track = 3000, nSec = 0, secs = [], line = false, key = "";
  const el = (tag, cls, parent = svg) => {
    const e = document.createElementNS(NS, tag);
    e.setAttribute("class", cls);
    parent.append(e);
    return e;
  };
  const ring = el("g", "c-ring"), limits = el("g", "c-limits"), marks = el("g", "c-marks");
  const target = el("path", "c-target"), est = el("path", "c-est"), cart = el("path", "c-cart"), head = el("circle", "c-head");
  const mid = el("text", "c-mid"), sub = el("text", "c-sub");
  head.setAttribute("r", 9);

  const px = (mm) => X0 + (mm / track) * W;
  const at = (mm, r = R) => {
    const a = (mm / track) * 2 * Math.PI;
    return [C + r * Math.sin(a), C - r * Math.cos(a)];
  };
  const arc = (from, to) => {
    if (line) return `M${px(from).toFixed(1)} ${Y} H${px(to).toFixed(1)}`;
    const [x0, y0] = at(from), [x1, y1] = at(to);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${to - from > track / 2 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  // c: { line（直線か）, len（長さ）, sec（1 区間の長さ）, lo・hi（直線で、先頭が動いてよい範囲） }
  function layout(c) {
    if (JSON.stringify(c) === key) return;
    key = JSON.stringify(c);
    line = c.line; track = c.len; nSec = Math.max(1, Math.ceil(c.len / c.sec - 1e-6));
    svg.setAttribute("viewBox", line ? "0 0 800 130" : "0 0 320 320");
    svg.classList.toggle("line", line);
    ring.replaceChildren(); marks.replaceChildren(); limits.replaceChildren();
    target.setAttribute("d", line ? `M0 ${Y - 18} l-9 -15 h18 z` : `M${C} ${C - R - 13} l-8 -14 h16 z`);
    for (const [t, y] of [[mid, C], [sub, C + 24]]) { t.setAttribute("x", C); t.setAttribute("y", y); t.toggleAttribute("hidden", line); }
    if (line) return layoutLine(c);
    const n = nSec;
    const w = track / n, gap = Math.min(w * 0.04, track * 0.004);
    // 1 区間だけのときは始点と終点が重なって描けないので、半分ずつに分ける
    secs = Array.from({ length: n }, (_, i) => {
      const p = el("path", "c-sec", ring);
      p.setAttribute("d", n > 1 ? arc(i * w + gap, (i + 1) * w - gap) : `${arc(0, track / 2)} ${arc(track / 2, track)}`);
      const t = el("text", "c-no", marks), [x, y] = at((i + 0.5) * w, R - 27);
      t.setAttribute("x", x); t.setAttribute("y", y); t.textContent = i + 1;
      return p;
    });
    const zero = el("text", "c-zero", marks);
    zero.setAttribute("x", C); zero.setAttribute("y", 12); zero.textContent = "0 mm";
  }

  function layoutLine(c) {
    secs = Array.from({ length: nSec }, (_, i) => {
      const p = el("path", "c-sec", ring), a = i * c.sec, b = Math.min(track, a + c.sec), g = (track / W) * 2;
      p.setAttribute("d", arc(a + (i ? g : 0), b - (b < track ? g : 0)));
      return p;
    });
    for (const [a, b] of [[0, c.lo], [c.hi, track]]) if (b > a) el("path", "c-stop", limits).setAttribute("d", `M${px(a)} ${Y - 14} H${px(b)} V${Y + 14} H${px(a)} z`);
    const step = [50, 100, 200, 500].find((s) => track / s <= 12) || 1000;
    for (let mm = 0; mm <= track; mm += step) {
      const t = el("text", "c-no", marks);
      t.setAttribute("x", px(mm)); t.setAttribute("y", Y + 32); t.textContent = mm;
      el("path", "c-tick", marks).setAttribute("d", `M${px(mm)} ${Y + 16} v6`);
    }
    for (const [x, s] of [[X0 + 30, "← 後"], [X0 + W - 30, "前 →"]]) { const t = el("text", "c-way", marks); t.setAttribute("x", x); t.setAttribute("y", Y + 56); t.textContent = s; }
  }

  // s: { x, len（台車の長さ）, ok（位置が使えるか）, on（ON の区間のビット）, target（null = なし）, est（センサーなしの推定の位置。null = なし）, mid, sub }
  function draw(s) {
    secs.forEach((p, i) => p.classList.toggle("on", !!(s.on & (1 << i))));
    for (const e of [cart, head]) e.classList.toggle("lost", !s.ok);
    const len = line ? s.len : Math.min(s.len, track * 0.49), hold = (x) => (line ? Math.min(Math.max(x, 0), track) : x);
    cart.setAttribute("d", arc(hold(s.x - len), hold(s.x)));
    est.toggleAttribute("hidden", s.est === null);
    if (s.est !== null) est.setAttribute("d", line ? `M${px(hold(s.est - len))} ${Y - 13} H${px(hold(s.est))} V${Y + 13} H${px(hold(s.est - len))} z` : "");
    const [hx, hy] = line ? [px(hold(s.x)), Y] : at(s.x);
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

  layout({ line: false, len: 3000, sec: 300 });
  return { layout, draw };
}
