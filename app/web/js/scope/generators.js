// 信号源 Gen1 (CH1 PWM) / Gen2 (CH2 波形) の操作カードと、PWM / WAVE コマンドの送信・応答
import { $, $$, fmtHz } from "../util.js";
import { S, save } from "./state.js";

const UNITS = { Hz: 1, kHz: 1e3, MHz: 1e6 };
const DEBOUNCE_MS = 120;
const FREQ_CFG = {
  pwm: { min: 0.1, max: 10e6, chips: [1, 1e3, 1e4, 1e5, 1e6, 1e7] },
  wave: { min: 1, max: 24e3, chips: [10, 100, 1e3, 5e3, 2e4] },
};
const chipLabel = (f) => fmtHz(f).replace(" ", "");
const autoUnit = (f) => (f >= 1e6 ? "MHz" : f >= 1e3 ? "kHz" : "Hz");
const tidy = (f) => Number(f.toPrecision(3));

export function createGenerators({ send, connected, redraw, toast }) {
  const out = { pwm: false, wave: false };   // デバイス側の出力状態 (応答で更新)
  const setters = {};   // ソフトキーから値を変えるための入口

  function buildFreq(el) {
    const ch = el.dataset.ch, cfg = FREQ_CFG[ch];
    el.append($("#tpl-freq").content.cloneNode(true));
    const num = $(".num", el), unit = $(".unit-sel", el), range = $(".range", el);
    const lmin = Math.log10(cfg.min), lmax = Math.log10(cfg.max);

    const show = () => {
      const f = S[ch].f;
      num.value = Number((f / UNITS[unit.value]).toPrecision(7));
      range.value = Math.round((Math.log10(Math.min(Math.max(f, cfg.min), cfg.max)) - lmin) / (lmax - lmin) * 1000);
    };
    const set = (f, keepUnit = false) => {
      if (!(f > 0)) return show();
      S[ch].f = f;
      if (!keepUnit) unit.value = autoUnit(f);
      show();
      changed(ch);
    };
    range.addEventListener("input", () => set(tidy(10 ** (lmin + range.value / 1000 * (lmax - lmin)))));
    num.addEventListener("change", () => set(parseFloat(num.value) * UNITS[unit.value], true));
    unit.addEventListener("change", show);
    for (const f of cfg.chips) {
      const b = document.createElement("button");
      b.className = "chip"; b.textContent = chipLabel(f);
      b.addEventListener("click", () => set(f));
      $(".chips", el).append(b);
    }
    unit.value = autoUnit(S[ch].f);
    show();
    setters[`${ch}.f`] = set;
  }

  function buildPct(el) {
    const { ch, key, label, step } = el.dataset;
    el.append($("#tpl-pct").content.cloneNode(true));
    const num = $(".num", el), range = $(".range", el);
    $(".name", el).textContent = label;
    num.step = step; range.step = step;
    const show = () => { num.value = S[ch][key]; range.value = S[ch][key]; };
    const set = (v) => {
      if (!isFinite(v)) return show();
      S[ch][key] = Math.min(Math.max(Number(v.toFixed(3)), 0), 100);
      show();
      changed(ch);
    };
    range.addEventListener("input", () => set(parseFloat(range.value)));
    num.addEventListener("change", () => set(parseFloat(num.value)));
    for (const v of el.dataset.chips.split(",")) {
      const b = document.createElement("button");
      b.className = "chip"; b.textContent = `${v}%`;
      b.addEventListener("click", () => set(Number(v)));
      $(".chips", el).append(b);
    }
    show();
    setters[`${ch}.${key}`] = set;
  }

  $$(".freq").forEach(buildFreq);
  $$(".pct").forEach(buildPct);

  const typeBtns = $$("#wave-type button");
  const showType = () => typeBtns.forEach((b) => b.classList.toggle("sel", b.dataset.v === S.wave.type));
  const setType = (v) => { S.wave.type = v; showType(); changed("wave"); };
  typeBtns.forEach((b) => b.addEventListener("click", () => setType(b.dataset.v)));
  showType();

  for (const ch of ["pwm", "wave"]) {
    $(`#${ch}-on`).addEventListener("change", (e) => {
      out[ch] = e.target.checked;   // 応答が来るまでの仮の状態
      apply(ch, true);
    });
  }
  function toggleOutput(ch) {
    const sw = $(`#${ch}-on`);
    if (sw.disabled) return toast("先に接続してください", true);
    sw.checked = !sw.checked;
    sw.dispatchEvent(new Event("change"));
  }

  // ---------------------------------------------------------------------
  // commands
  // ---------------------------------------------------------------------
  const pending = {};
  function changed(ch) {
    save();
    redraw();
    clearTimeout(pending[ch]);
    pending[ch] = setTimeout(() => apply(ch, false), DEBOUNCE_MS);
  }

  function apply(ch, fromSwitch) {
    clearTimeout(pending[ch]);
    if (!connected()) return;
    const on = $(`#${ch}-on`).checked;
    if (ch === "pwm") {
      if (on) send(`PWM ${+S.pwm.f.toPrecision(7)} ${+S.pwm.duty.toFixed(4)}`);
      else if (fromSwitch) send("PWM OFF");
    } else {
      if (on) send(`WAVE ${S.wave.type} ${+S.wave.f.toPrecision(7)} ${S.wave.amp} ${S.wave.ofs}`);
      else if (fromSwitch) send("WAVE OFF");
    }
    redraw();
  }

  function setInfo(ch, text, active) {
    const el = $(`#${ch}-info`);
    el.textContent = text;
    el.classList.toggle("active", active);
  }

  // "OK PWM ..." / "OK WAVE ..." (k は kv(line))。扱った行なら true
  function handleLine(line, k) {
    const ch = line.startsWith("OK PWM") ? "pwm" : line.startsWith("OK WAVE") ? "wave" : null;
    if (!ch) return false;
    const on = !/ OFF\b/.test(line);
    out[ch] = on;
    $(`#${ch}-on`).checked = on;
    let t = "停止中";
    if (on) {
      const f = fmtHz(parseFloat(k.f));
      t = ch === "pwm" ? `${f} / ${parseFloat(k.duty).toFixed(3)}% [${k.mode}${k.mode === "HW" ? ` ${k.steps}段` : ""}]`
                       : `${f} [${k.n}点, 更新 ${fmtHz(parseFloat(k.fs))}]`;
      if (k.clamped === "1") t += " ※範囲制限";
    }
    setInfo(ch, t, on);
    return true;
  }

  function onConnect() {
    $$(".switch input").forEach((s) => (s.disabled = false));
  }
  function onDisconnect() {
    out.pwm = out.wave = false;
    $$(".switch input").forEach((s) => { s.checked = false; s.disabled = true; });
    setInfo("pwm", "未接続", false);
    setInfo("wave", "未接続", false);
  }

  return { out, setters, setType, toggleOutput, handleLine, onConnect, onDisconnect };
}
