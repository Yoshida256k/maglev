// 走行の画面の「設定」：ボードのパラメータの一覧と入力、母線のシャントで測れる範囲と、電流の合わせ込み
import { $ } from "../util.js";
import { PARAM_GROUPS, CHOICES } from "./drivetext.js";

// view：drive.js の今の値と操作（view.P はパラメータ、view.bus は母線の電流の最近の値）
export function createParams(view) {
  const { q, text, val, api } = view;

  function build() {
    const left = new Set(Object.keys(view.P));
    const groups = PARAM_GROUPS.map(([t, m]) => [t, Object.entries(m).filter(([n]) => left.delete(n))]);
    groups.push(["その他", [...left].map((n) => [n, ""])]);
    const host = q(".d-params");
    host.replaceChildren();
    for (const [title, items] of groups) {
      if (!items.length) continue;
      const h = document.createElement("h3");
      h.textContent = title;
      host.append(h);
      for (const [name, text] of items) {
        const p = view.P[name], row = document.createElement("label");
        row.className = "d-param";
        row.dataset.name = name;
        row.innerHTML = `<span><b></b><small></small></span>${CHOICES[name] ? `<select></select>` : `<input type="number" step="any" inputmode="decimal"><span class="unit"></span>`}`;
        row.classList.toggle("pick", !!CHOICES[name]);
        $("b", row).textContent = name;
        $("small", row).textContent = `${text}${text ? "　" : ""}（${p.min}〜${p.max}、既定 ${p.def}）`;
        if (!CHOICES[name]) $(".unit", row).textContent = p.unit === "-" ? "" : p.unit === "mohm" ? "mΩ" : p.unit;
        $("input, select", row).addEventListener("change", (e) => {
          const v = parseFloat(e.target.value);
          if (isFinite(v)) api.send(`INV SET ${name} ${v}`);
          else show(name);
        });
        host.append(row);
        show(name);
      }
      if (view.P.SHUNT_A && title.includes("INA226")) buildShunt(host);
    }
  }
  // 測れる範囲と、電流の合わせ込み。分かっている電流を流し、その値を入れると、係数を決める
  function buildShunt(host) {
    const e = document.createElement("div");
    e.className = "d-shunt";
    e.innerHTML = `<p class="d-range"></p>
      <div class="d-row"><span class="d-name">実際の電流</span><input type="number" class="d-ireal" inputmode="decimal" min="0" step="any" aria-label="テスターなどで測った、実際の電流 A"><span class="unit">A</span><button class="btn d-ical">合わせる</button></div>
      <p class="note">出力を切り、安定化電源でシャントに 1〜2 A を流して（電流の上限を 0 A にしてから電源を入れ、少しずつ上げる）、テスターの値を入れて押す。シャントや線を替えたら、やり直す。残すときは「保存」を押す。</p>`;
    host.append(e);
    $(".d-ical", e).addEventListener("click", () => {
      const real = parseFloat($(".d-ireal", e).value), seen = view.bus.length ? view.bus.reduce((a, b) => a + b, 0) / view.bus.length : 0;
      if (view.dev.ina !== "1") return api.toast("INA226 が見つかりません。配線と電源を確かめてください", true);
      if (!(real >= 0.5) || Math.abs(seen) < 0.2) return api.toast("0.5 A 以上（できれば 1〜2 A）を流してから、実際の電流を入れてください", true);
      if (seen < 0) return api.toast("電流の向きが逆です。INA226 の IN+ と IN− を入れ替えてください", true);
      const k = val("I_BUS_CAL", 1) * real / seen;
      if (!(k >= 0.5 && k <= 2)) return api.toast(`測った値（${seen.toFixed(2)} A）と違いすぎます。シャントの選び方と配線を確かめてください`, true);
      view.bus = [];
      api.send(`INV SET I_BUS_CAL ${k.toFixed(4)}`);
    });
    paintShunt();
  }
  function paintShunt() {
    const e = q(".d-range");
    if (!e) return;
    const ext = val("SHUNT_A", 0) > 0 ? 75 / val("SHUNT_A", 0) : 0, own = val("R_INA", 0), r = ext && own ? ext * own / (ext + own) : ext || own, k = val("I_BUS_CAL", 1);
    text(".d-range", !r ? "シャントもモジュールの抵抗もないので、電流は測れない" : `測れる範囲 約 ±${(81.92 / r * k).toFixed(0)} A、1 目盛り ${(2.5 / r * k).toFixed(1)} mA（合わせた抵抗 ${r.toFixed(2)} mΩ）${ext && own ? `。モジュールの側にも、電流の最大 約 ${(ext / (ext + own) * 100).toFixed(0)} % が流れる` : ""}`);
  }
  function show(name) {
    const row = q(`.d-param[data-name="${name}"]`);
    if (!row) return;
    const now = $("input, select", row), list = CHOICES[name];
    if (list) now.replaceChildren(...[...list, ...(list.some(([v]) => v === view.P[name].v) ? [] : [[view.P[name].v, `${view.P[name].v} A / 75 mV`]])].map(([v, t]) => new Option(t, v)));   // 一覧にない値も、そのまま見せる
    now.value = view.P[name].v;
    row.classList.toggle("changed", view.P[name].v !== view.P[name].def);
  }
  function receive(msg) {
    const m = msg.match(/^PRM (\w+)=(\S+) def=(\S+) min=(\S+) max=(\S+) unit=(.*)$/);
    if (!m) return;
    view.P[m[1]] = { v: +m[2], def: +m[3], min: +m[4], max: +m[5], unit: m[6] };
    show(m[1]);
  }

  return { build, paintShunt, show, receive };
}
