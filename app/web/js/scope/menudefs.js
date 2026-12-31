// ソフトキーの各メニューの中身。menuFor(名前) が [見出し, 項目] を返す (項目の形は menus.js の先頭を参照)
import { $, fmtHz, fmtSI } from "../util.js";
import { S, SC, save } from "./state.js";
import { COLORS } from "./signals.js";
import { MEAS_TYPES, FFT_N, WINDOWS } from "./measure.js";
import { frame, stats, TDIVS, FFT_SPANS, FFT_DBDIV } from "./capture.js";

const MAX_MEAS = 8;

// app: { inv, gens, connected(), redraw(), rerender(), toast(), setMenu(), stepTdiv(), autoScale() }
export function createMenus({ inv, gens, connected, redraw, rerender, toast, setMenu, stepTdiv, autoScale }) {
  const toggleItem = (label, get, set, color) =>
    ({ label, value: () => (get() ? "ON" : "OFF"), onClick: () => { set(!get()); save(); redraw(); }, lit: get, color });
  const srcOpts = () => (frame ? frame.all : []).map((c) => ({ v: c.id, label: `${c.id}: ${c.label}`, short: `${c.id} ${c.label}`, color: c.color }));
  const viewItem = () => ({
    label: "インバータ表示",
    options: () => [{ v: "avg", label: "平均 (RC 後)" }, { v: "sw", label: "スイッチング波形" }],
    get: () => SC().invView, set: (v) => { SC().invView = v; save(); redraw(); },
  });
  const probeItem = () => ({
    label: "プローブ",
    options: () => [{ v: "rc", label: "RC フィルタ後" }, { v: "ideal", label: "理想 (PWM 平均)" }],
    get: () => S.sim.mode, set: (v) => { S.sim.mode = v; save(); redraw(); },
  });
  const invBtn = (cls) => $(`#inv-card .${cls}`);
  const invProxy = (label, cls) => ({ label, onClick: () => invBtn(cls).click(), disabled: () => invBtn(cls).disabled });

  function menuFor(name) {
    const sc = SC(), mode = sc.mode;
    if (name.startsWith("ch")) {
      const id = name.slice(2);
      const on = sc.on[mode];
      const items = [toggleItem("表示", () => !!on[id], (v) => (on[id] = v), COLORS[id])];
      if (mode === "gen") {
        if (id === "1") items.push(toggleItem("GP1 反転表示", () => sc.ch1b, (v) => (sc.ch1b = v)));
        else items.push(probeItem(),
          { label: "R", num: { get: () => S.sim.R, set: (v) => { S.sim.R = v; save(); redraw(); }, step: 100, unit: "Ω", min: 1 } },
          { label: "C", num: { get: () => S.sim.CnF, set: (v) => { S.sim.CnF = v; save(); redraw(); }, step: 1, unit: "nF", min: 0.001 } });
      } else {
        items.push(viewItem());
        if (id === "M") items.push(toggleItem("線間 3 本", () => sc.mAll, (v) => (sc.mAll = v)));
      }
      const ch = frame && frame.byId[id];
      return [`CH ${id}${ch ? " " + ch.label : ""}`, items];
    }
    switch (name) {
      case "meas": {
        const list = () => sc.meas[mode];
        return ["測定", [
          { label: "ソース", options: srcOpts, get: () => sc.msel.s, set: (v) => { sc.msel.s = v; save(); } },
          { label: "種類", options: () => Object.entries(MEAS_TYPES).map(([v, o]) => ({ v, label: o.label })),
            get: () => sc.msel.t, set: (v) => { sc.msel.t = v; save(); setMenu(); } },
          sc.msel.t === "phase"
            ? { label: "ソース 2", options: srcOpts, get: () => sc.msel.s2, set: (v) => { sc.msel.s2 = v; save(); } }
            : toggleItem("統計", () => sc.stats, (v) => { sc.stats = v; stats.clear(); }),
          { label: "追加", value: () => `${list().length}/${MAX_MEAS}`, disabled: () => list().length >= MAX_MEAS,
            onClick: () => { list().push({ ...sc.msel }); save(); redraw(); } },
          { label: "最後を削除", disabled: () => !list().length, onClick: () => { list().pop(); save(); redraw(); } },
          { label: "全消去", disabled: () => !list().length, onClick: () => { list().length = 0; save(); redraw(); } },
        ]];
      }
      case "cursor":
        return ["カーソル", [
          { label: "モード", options: () => [{ v: "off", label: "Off" }, { v: "x", label: "X (時間)" }, { v: "y", label: "Y (電圧)" }, { v: "xy", label: "X + Y" }],
            get: () => sc.cur.mode, set: (v) => { sc.cur.mode = v; save(); rerender(); } },
          { label: "Y ソース", options: srcOpts, get: () => sc.cur.src, set: (v) => { sc.cur.src = v; save(); rerender(); } },
          { label: "位置リセット", onClick: () => { Object.assign(sc.cur, { x1: 0.35, x2: 0.65, y1: 0.3, y2: 0.6 }); save(); rerender(); } },
          { label: "操作", value: () => "画面をドラッグ", onClick: () => toast("画面上をドラッグすると、近いカーソルが動きます"), disabled: () => sc.cur.mode === "off" },
        ]];
      case "fft":
        return ["FFT", [
          toggleItem("FFT", () => sc.fft.on, (v) => (sc.fft.on = v), COLORS.M),
          { label: "ソース", options: srcOpts, get: () => (frame && frame.fft ? frame.fft.src : sc.fft.src[mode]),
            set: (v) => { sc.fft.src[mode] = v; save(); redraw(); } },
          { label: "窓関数", options: () => Object.entries(WINDOWS).map(([v, o]) => ({ v, label: o.label })),
            get: () => sc.fft.win, set: (v) => { sc.fft.win = v; save(); redraw(); } },
          { label: "スパン", options: () => [{ v: "auto", label: "自動 (基本波の 25 次まで)", short: frame && frame.fft ? `自動 ${fmtHz(frame.fft.fmax)}` : "自動" },
              ...FFT_SPANS.map((v) => ({ v, label: `0 〜 ${fmtHz(v)}` }))],
            get: () => sc.fft.span, set: (v) => { sc.fft.span = v; save(); redraw(); } },
          { label: "dB/div", options: () => FFT_DBDIV.map((v) => ({ v, label: `${v} dB/div` })),
            get: () => sc.fft.dbDiv || 10, set: (v) => { sc.fft.dbDiv = v; save(); redraw(); } },
          { label: "ピーク · Δf", value: () => `${sc.fft.peaks ? "ON" : "OFF"} ${frame && frame.fft ? fmtSI(frame.fft.sp.df, "Hz", 2) : ""}`,
            lit: () => sc.fft.peaks,
            onClick: () => { sc.fft.peaks = !sc.fft.peaks; save(); redraw();
              toast(`FFT: ${FFT_N} 点、サンプリング = 4 × スパン、記録時間 ${frame && frame.fft ? fmtSI(frame.fft.dur, "s", 3) : "-"}`); } },
        ]];
      case "trig": {
        const tr = () => sc.trig[mode];
        return ["トリガ", [
          { label: "ソース", options: srcOpts, get: () => tr().src, set: (v) => { tr().src = v; save(); redraw(); } },
          { label: "スロープ", options: () => [{ v: "rise", label: "↑ 立上り" }, { v: "fall", label: "↓ 立下り" }],
            get: () => tr().slope, set: (v) => { tr().slope = v; save(); redraw(); } },
          { label: "レベル", options: () => [{ v: true, label: "自動 (50%)" }, { v: false, label: "手動" }],
            get: () => tr().auto, set: (v) => { tr().auto = v; if (!v && frame) tr().level = +frame.trig.level.toFixed(3); save(); redraw(); } },
          { label: "レベル値", num: { get: () => +(frame ? frame.trig.level : tr().level).toFixed(3),
            set: (v) => { tr().level = v; tr().auto = false; save(); redraw(); }, step: 0.1, unit: "V" } },
          { label: "50% に設定", onClick: () => { if (frame) tr().level = +frame.trig.autoLevel.toFixed(3); tr().auto = false; save(); redraw(); } },
          { label: "位置", value: () => (Math.abs(sc.tpos[mode] - 0.5) < 1e-6 ? "中央" : `${Math.round(sc.tpos[mode] * 100)}% → 中央へ`),
            onClick: () => { sc.tpos[mode] = 0.5; save(); redraw(); } },
        ]];
      }
      case "disp":
        return ["表示", [
          viewItem(),
          { label: "取込モード", options: () => [{ v: "auto", label: "自動 (詰まったら平均を重ねる)", short: "自動" },
                                                 { v: "normal", label: "ノーマル (包絡線)", short: "ノーマル" },
                                                 { v: "hires", label: "高分解能 (平均)", short: "高分解能" }],
            get: () => sc.acq, set: (v) => { sc.acq = v; save(); redraw(); } },
          toggleItem("補間表示", () => sc.interp, (v) => (sc.interp = v)),
          toggleItem("設定プレビュー", () => sc.preview, (v) => (sc.preview = v)),
          toggleItem("測定統計", () => sc.stats, (v) => { sc.stats = v; stats.clear(); }),
          { label: "統計リセット", onClick: () => { stats.clear(); redraw(); } },
        ]];
      case "horiz": {
        const h = () => sc.h[mode];
        return ["水平 (時間軸)", [
          { label: "モード", options: () => [{ v: "auto", label: "自動 (トリガソースに追従)" }, { v: "manual", label: "手動" }],
            get: () => h().mode, set: (v) => { if (v === "manual" && frame) h().tdiv = frame.tdiv; h().mode = v; save(); redraw(); } },
          { label: "◀ 縮小", value: () => "s/div ↑", onClick: () => stepTdiv(-1) },
          { label: "拡大 ▶", value: () => "s/div ↓", onClick: () => stepTdiv(1) },
          { label: "s/div", options: () => TDIVS.map((v) => ({ v, label: fmtSI(v, "s/div", 3), short: fmtSI(v, "s/", 3) })),
            get: () => (frame ? frame.tdiv : h().tdiv), set: (v) => { h().mode = "manual"; h().tdiv = v; save(); redraw(); } },
          { label: "Auto Scale", onClick: () => { autoScale(); save(); redraw(); } },
          { label: "操作", value: () => "画面の左右", onClick: () => toast("画面の右端クリック=拡大、左端=縮小。マウスホイールでも変更できます") },
        ]];
      }
      case "util":
        return ["Utility", [
          { label: "接続方式", options: () => [{ v: "auto", label: "自動" }, { v: "serial", label: "Web Serial (PC)" }, { v: "usb", label: "WebUSB (Android)" }],
            get: () => S.method, set: (v) => { S.method = v; $("#method").value = v; save(); } },
          { label: "接続", value: () => (connected() ? "切断する" : "接続する"), onClick: () => $("#connect").click() },
          { label: "ログ消去", onClick: () => { $("#log").innerHTML = ""; } },
        ]];
      case "gen1":
        return ["Gen1 PWM", [
          { label: "出力", value: () => ($("#pwm-on").checked ? "ON" : "OFF"), lit: () => $("#pwm-on").checked,
            onClick: () => gens.toggleOutput("pwm"), disabled: () => !connected(), color: COLORS[1] },
          { label: "周波数", options: () => [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7].map((v) => ({ v, label: fmtHz(v) })),
            get: () => S.pwm.f, set: (v) => gens.setters["pwm.f"](v) },
          { label: "デューティ", options: () => [1, 10, 25, 50, 75, 90, 99].map((v) => ({ v, label: `${v}%` })),
            get: () => S.pwm.duty, set: (v) => gens.setters["pwm.duty"](v) },
          toggleItem("GP1 反転表示", () => sc.ch1b, (v) => (sc.ch1b = v)),
        ]];
      case "gen2":
        return ["Gen2 波形", [
          { label: "出力", value: () => ($("#wave-on").checked ? "ON" : "OFF"), lit: () => $("#wave-on").checked,
            onClick: () => gens.toggleOutput("wave"), disabled: () => !connected(), color: COLORS[2] },
          { label: "波形", options: () => [["SINE", "正弦"], ["TRI", "三角"], ["SAW", "のこぎり"], ["SQR", "矩形"]].map(([v, label]) => ({ v, label })),
            get: () => S.wave.type, set: gens.setType },
          { label: "周波数", options: () => [10, 100, 1e3, 5e3, 1e4, 2e4].map((v) => ({ v, label: fmtHz(v) })),
            get: () => S.wave.f, set: (v) => gens.setters["wave.f"](v) },
          { label: "振幅", options: () => [25, 50, 75, 100].map((v) => ({ v, label: `${v}%` })),
            get: () => S.wave.amp, set: (v) => gens.setters["wave.amp"](v) },
          probeItem(),
        ]];
      case "inv":
        return ["Inverter", [
          invProxy("有効化", "inv-enable"),
          invProxy("無効化", "inv-disable"),
          invProxy("運転", "inv-run"),
          invProxy("停止 (m→0)", "inv-stop"),
          viewItem(),
          { label: "相数", value: () => inv.simState().mode,
            onClick: () => { const m = inv.simState().mode === "3P" ? "1P" : "3P"; $(`#inv-card .inv-mode button[data-v="${m}"]`).click(); },
            disabled: () => $("#inv-card .inv-mode button").disabled },
        ]];
    }
    return ["", []];
  }

  return menuFor;
}
