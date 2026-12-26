// コース図：円の上に、区間・台車の位置・目標を描く（上が 0 mm、時計回りが「前」）
const NS = "http://www.w3.org/2000/svg";
const C = 160, R = 118;            // 中心と半径（viewBox は 320 × 320）

export function createCourse(svg, onPick) {
  svg.setAttribute("viewBox", "0 0 320 320");
  let track = 3000, nSec = 0, secs = [];
  const el = (tag, cls, parent = svg) => {
    const e = document.createElementNS(NS, tag);
    e.setAttribute("class", cls);
    parent.append(e);
    return e;
  };
  const ring = el("g", "c-ring"), marks = el("g", "c-marks");
  const target = el("path", "c-target"), cart = el("path", "c-cart"), head = el("circle", "c-head");
  const mid = el("text", "c-mid"), sub = el("text", "c-sub");
  head.setAttribute("r", 9);
  target.setAttribute("d", `M${C} ${C - R - 13} l-8 -14 h16 z`);
  for (const [t, y] of [[mid, C], [sub, C + 24]]) { t.setAttribute("x", C); t.setAttribute("y", y); }

  const at = (mm, r = R) => {
    const a = (mm / track) * 2 * Math.PI;
    return [C + r * Math.sin(a), C - r * Math.cos(a)];
  };
  const arc = (from, to) => {
    const [x0, y0] = at(from), [x1, y1] = at(to);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${to - from > track / 2 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  function layout(len, n) {
    if (len === track && n === nSec) return;
    track = len; nSec = n;
    ring.replaceChildren(); marks.replaceChildren();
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

  // s: { x, len（台車の長さ）, ok（位置が使えるか）, on（ON の区間のビット）, target（null = なし）, mid, sub }
  function draw(s) {
    secs.forEach((p, i) => p.classList.toggle("on", !!(s.on & (1 << i))));
    for (const e of [cart, head]) e.classList.toggle("lost", !s.ok);
    cart.setAttribute("d", arc(s.x - Math.min(s.len, track * 0.49), s.x));
    const [hx, hy] = at(s.x);
    head.setAttribute("cx", hx); head.setAttribute("cy", hy);
    target.toggleAttribute("hidden", s.target === null);
    if (s.target !== null) target.setAttribute("transform", `rotate(${(s.target / track) * 360} ${C} ${C})`);
    mid.textContent = s.mid; sub.textContent = s.sub;
  }

  svg.addEventListener("click", (e) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const dx = p.x - C, dy = p.y - C;
    if (Math.hypot(dx, dy) < R * 0.6) return;       // 真ん中は角度が決まりにくいので使わない
    const mm = ((Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1) * track;
    onPick(Math.round(mm / 10) * 10 % track);
  });

  layout(3000, 10);
  return { layout, draw };
}
