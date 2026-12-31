// アプリの入口: 接続・受信の振り分け・描画のタイミング・前面パネル。
// ESP32-S3（firmware/s3/）をつないだときは、オシロの画面の代わりに走行の画面 (drive.js) を出す。
// 部品は generators.js (Gen1/2)、inverter.js、capture.js (計算)、scope.js / readouts.js (表示)、menudefs.js (メニュー)
import { connect, connectBle, availableMethods, isAndroid } from "./transport.js";
import { calcPwm, calcWave } from "./scope/sim.js";
import { $, $$, kv } from "./util.js";
import { S, SC, save } from "./scope/state.js";
import { Scope } from "./scope/scope.js";
import { createInverter } from "./scope/inverter.js";
import { createGenerators } from "./scope/generators.js";
import { frame, compute, fftDue, TDIVS, FFT_SPANS, FFT_DBDIV } from "./scope/capture.js";
import { renderStatus, renderSidebar } from "./scope/readouts.js";
import { createSoftkeys } from "./scope/menus.js";
import { createMenus } from "./scope/menudefs.js";
import { createDrive } from "./drive/drive.js";

let link = null;                            // transport
let drive = null;                           // 走行の画面。S3 を初めてつないだときに作る
let wakeLock = null;
let raf = 0, rafCompute = false, rafTimer = 0, animTimer = 0, lastSig = "";

// ---------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------
function send(cmd) {
  if (!link) return;
  if (!["INV STATUS", "INV SENS", "INV BEAT"].includes(cmd) && !cmd.startsWith("INV REC GET")) log(cmd, "tx");     // 定期の問い合わせと合図はログに出さない
  link.write(cmd + "\n");
}

let lastInvLog = "";
function handleLine(line) {
  if (/^(PRM |REC |OK INV REC|EVT BRIDGE RSSI|\[\w+\] (alive|1s) )/.test(line)) return void (link?.s3 && drive.handleLine(line));   // 定期の表示・パラメータの一覧はログに出さない
  if (line.startsWith("OK INV") || line.startsWith("AUD ")) {
    // ポーリング応答は状態が変わったときだけログに残す
    const st = line.startsWith("OK INV") ? (line.match(/state=(\S+)/) || [])[1] : null;
    if (st && st !== lastInvLog) { log(line, "rx"); lastInvLog = st; }
  } else {
    log(line, line.startsWith("ERR") ? "er" : "rx");
  }
  if (link?.s3) return drive.handleLine(line);
  if (inv.handleLine(line)) return;
  const k = kv(line);
  try {
    if (gens.handleLine(line, k)) {
      // PWM / WAVE の応答
    } else if (line.startsWith("OK ID")) {
      setStatus(true, line.slice(6).split(" sys=")[0]);
      inv.setSupported(k.inv === "1");
    } else if (line.startsWith("ERR")) {
      toast(line, true);
    }
  } catch (e) {
    log(`応答を解析できません: ${e}`, "er");
  }
  redraw();
}

// ---------------------------------------------------------------------
// connection
// ---------------------------------------------------------------------
const method = $("#method");
method.value = S.method;
method.addEventListener("change", () => { S.method = method.value; save(); });
{
  const av = availableMethods();
  $("#support").textContent =
    `対応: Web Serial ${av.serial ? "○" : "×"} / WebUSB ${av.usb ? "○" : "×"} / Bluetooth ${av.ble ? "○" : "×"}${isAndroid ? " (Android)" : ""}`;
}

// 通信用の S3 の暗証番号。合ったものを覚えておく
const BT_KEY = "fgen-bt-key";
let btKey = "";
function askKey(wrong) {
  if (!wrong) { try { btKey = localStorage.getItem(BT_KEY) || ""; } catch {} if (btKey) return btKey; }
  btKey = (prompt(`${wrong ? "暗証番号が違います。\n" : ""}通信用のボードの暗証番号（6 桁）を入れてください。\n番号は、ボードを PC に USB でつないで KEY と送ると分かります`, "") || "").trim();
  return btKey;
}

$("#bt").hidden = !availableMethods().ble;
$("#bt").addEventListener("click", () => open(async () => {
  const l = await connectBle(askKey);
  try { localStorage.setItem(BT_KEY, btKey); } catch {}
  return l;
}));
$("#connect").addEventListener("click", () => (link ? disconnect() : open(() => connect(S.method))));

let opening = false;
async function open(make) {
  if (link || opening) return;
  opening = true;
  $("#bt").disabled = $("#connect").disabled = true;
  try {
    link = await make();
  } catch (e) {
    link = null;
    if (e && e.name === "NotFoundError") return;          // 選択キャンセル
    toast(`接続できません: ${e.message || e}`, true);
    log(String(e), "er");
    return;
  } finally {
    opening = false;
    $("#bt").disabled = $("#connect").disabled = false;
  }
  $("#bt").hidden = true;
  link.onLine = handleLine;
  link.onClose = (e) => {
    log(`切断: ${e && e.message ? e.message : e}`, "er");
    disconnect(false);
  };
  setStatus(true, link.kind);
  $("#connect").textContent = "切断";
  $("#connect").classList.remove("primary");
  if (!link.s3) gens.onConnect();
  log(`接続 (${link.kind})`, "rx");
  if (link.s3) showDrive();
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
  if (!link || link.s3) return;
  inv.onConnect();
  send("ID");
  send("STATUS");
  redraw();
}

// S3: オシロの画面を隠して、走行の画面に替える。通信ログは共用
function showDrive() {
  if (!drive) {
    const root = document.createElement("main");
    root.className = "drive";
    $(".inst").after(root);
    drive = createDrive(root, { send, connected: () => !!link, wireless: () => link?.kind === "Bluetooth", toast });
  }
  setStatus(true, link.kind === "Bluetooth" ? "Bluetooth" : `地上の S3 (${link.kind})`);
  $(".inst").hidden = true;
  $(".brand").innerHTML = "浮いてるミニ四駆<small>運転</small>";
  drive.logHost.append($("#log"));
  drive.onConnect();
}

const brand = $(".brand").innerHTML;
function hideDrive(lost, l) {
  if (!drive?.active) return;
  drive.onDisconnect();
  $('[data-panel="util"]').append($("#log"));
  $(".inst").hidden = false;
  $(".brand").innerHTML = brand;
  if (lost) toast(l?.kind === "Bluetooth" ? "Bluetooth が切れました。地上のボードは、台車を止めて出力を切ります" : "地上のボードとの USB が切れました。ボードは出力を止めます", true);
}

async function disconnect(closeLink = true) {
  const l = link;
  link = null;
  hideDrive(!closeLink, l);
  $("#bt").hidden = !availableMethods().ble;
  if (l && closeLink) await l.close();
  gens.onDisconnect();
  setStatus(false);
  inv.onDisconnect();
  $("#connect").textContent = "接続";
  $("#connect").classList.add("primary");
  try { await wakeLock?.release(); } catch {}
  wakeLock = null;
  redraw();
}

function setStatus(on, text) {
  const st = $("#status");
  st.classList.toggle("on", on);
  st.textContent = on ? text : "未接続";
}

// ---------------------------------------------------------------------
// scope: 入力をそろえて計算 (capture.js) し、描く
// ---------------------------------------------------------------------
const scope = new Scope($("#scope"));
const gens = createGenerators({ send, connected: () => !!link, redraw, toast });
const inv = createInverter($("#inv-card"), {
  send,
  sendBytes: (b) => link && link.writeBytes(b),
  connected: () => !!link,
  toast,
  redraw,
});

const rcValue = () => { const rc = (S.sim.R || 0) * (S.sim.CnF || 0) * 1e-9; return rc > 0 ? rc : 0; };

function simInputs() {
  const sc = SC(), mode = sc.mode;
  return mode === "gen"
    ? { mode, pwm: calcPwm(S.pwm.f, S.pwm.duty), wave: calcWave(S.wave.type, S.wave.f, S.wave.amp, S.wave.ofs),
        showB: sc.ch1b, probe: S.sim.mode, rc: rcValue(), active: { pwm: !!link && gens.out.pwm, wave: !!link && gens.out.wave },
        actual: !!link && !sc.preview }
    : { mode, inv: inv.simState({ interp: sc.interp, actual: !sc.preview }), invView: sc.invView, mAll: sc.mAll };
}

// 計算の入力が前回と同じなら再計算しない (値の変わらないポーリング応答など)
function signature(st) {
  const sc = SC();
  let iv = null;
  if (st.inv) {
    const a = st.inv.audio;
    iv = { ...st.inv, c: st.inv.c.fcAct, audio: a ? [a.name, a.fs, Math.round(a.pos * a.dur * 10)] : null };   // 0.1 s 刻み
  }
  return JSON.stringify([st.mode, st.pwm, st.mode === "gen" ? S.wave : null, st.showB, st.probe, st.rc, st.active,
                         iv, st.invView, st.mAll, st.actual, sc.on, sc.trig, sc.meas, sc.stats, sc.fft, sc.h, sc.tpos]);
}

function redraw() { schedule(true); }
function rerender() { schedule(false); }
// 描画は requestAnimationFrame で行うが、フレームが来ない場合 (裏に回った窓など) に備えてタイマーでも保険をかける
function schedule(full) {
  if (drive?.active) return;                          // オシロの画面は隠れている
  rafCompute = rafCompute || full;
  if (raf) return;
  const run = () => {
    if (!raf) return;
    cancelAnimationFrame(raf);
    clearTimeout(rafTimer);
    raf = 0;
    if ((rafCompute && SC().run) || !frame) {
      const st = simInputs();
      const sig = signature(st);
      if (sig !== lastSig || fftDue() || !frame) { compute(st, redraw); lastSig = sig; }
      // 補間表示: 予測値が目標に達するまで約 30 fps で描き直す
      if (st.inv && st.inv.moving && SC().interp) {
        clearTimeout(animTimer);
        animTimer = setTimeout(redraw, 33);
      }
    }
    rafCompute = false;
    render();
  };
  raf = requestAnimationFrame(run);
  rafTimer = setTimeout(run, 60);
}

function render() {
  if (!frame) return;
  const sc = SC();
  const d = scope.draw({ ...frame, cursors: sc.cur });
  frame.hires = d.hires;
  renderStatus(inv.simState().mode);
  renderSidebar();
  renderKeys();
  softkeys.refresh();
}

// ---------------------------------------------------------------------
// front panel
// ---------------------------------------------------------------------
const softkeys = createSoftkeys($("#softkeys"), $("#popup"));

function chExists(id) { return !!(frame && frame.byId[id]); }

function renderKeys() {
  const sc = SC();
  for (const k of $$("#front .key")) {
    const key = k.dataset.key;
    let lit = false, dis = false;
    if (key === "run") {
      lit = true;
      k.classList.toggle("stopped", !sc.run);
      const t = sc.run ? "Run" : "Stop";
      if (k.textContent !== t) k.textContent = t;
    }
    else if (key === "ch") { const id = k.dataset.ch; dis = !chExists(id); lit = !dis && !!sc.on[sc.mode][id]; }
    else if (key === "fft") lit = sc.fft.on;
    else if (key === "cursor") lit = sc.cur.mode !== "off";
    else if (["meas", "trig", "disp", "util", "horiz"].includes(key)) lit = sc.menu === key;
    else if (key.startsWith("gen") || key === "inv") lit = sc.panel === key;
    k.classList.toggle("lit", lit);
    k.disabled = dis;
  }
  for (const p of $$("[data-panel]")) p.hidden = p.dataset.panel !== sc.panel;
}

function pressKey(key, id) {
  const sc = SC();
  switch (key) {
    case "run": sc.run = !sc.run; break;
    case "auto": autoScale(); break;
    case "ch": {
      const on = sc.on[sc.mode];
      if (!on[id]) { on[id] = true; sc.menu = `ch${id}`; }
      else if (sc.menu === `ch${id}`) on[id] = false;
      else sc.menu = `ch${id}`;
      break;
    }
    case "fft":
      if (!sc.fft.on) sc.fft.on = true;
      else if (sc.menu === "fft") sc.fft.on = false;
      sc.menu = "fft";
      break;
    case "cursor":
      if (sc.cur.mode === "off") sc.cur.mode = "x";
      sc.menu = "cursor";
      break;
    case "util": sc.menu = "util"; sc.panel = "util"; break;
    case "gen1": case "gen2": sc.mode = "gen"; sc.panel = key; sc.menu = key; break;
    case "inv": sc.mode = "inv"; sc.panel = "inv"; sc.menu = "inv"; break;
    default: sc.menu = key;
  }
  save();
  setMenu();
  redraw();
}
$$("#front .key").forEach((k) => k.addEventListener("click", () => pressKey(k.dataset.key, k.dataset.ch)));
$("#statusbar").addEventListener("click", (e) => { if (e.target.closest('[data-act="horiz"]')) pressKey("horiz"); });

// 時間軸を 1 段変える。dir = +1: 拡大 (s/div を小さく) / -1: 縮小
function stepTdiv(dir) {
  const sc = SC(), h = sc.h[sc.mode];
  const cur = h.mode === "manual" ? h.tdiv : frame ? frame.tdiv : h.tdiv;
  let i = TDIVS.findIndex((v) => v >= cur * 0.999);
  if (i < 0) i = TDIVS.length - 1;
  i = Math.min(Math.max(i - dir, 0), TDIVS.length - 1);
  h.mode = "manual";
  h.tdiv = TDIVS[i];
  save();
  redraw();
}

// いま選んでいる発生器の主チャンネルでトリガし、時間軸を自動に戻す
function autoScale() {
  const sc = SC();
  const src = sc.mode === "gen" && sc.panel === "gen2" ? "2" : "1";
  if (sc.mode === "gen") sc.on.gen[src] = true;
  else sc.on.inv = { 1: true, 2: true, 3: true, M: true };
  sc.trig[sc.mode] = { ...sc.trig[sc.mode], src, slope: "rise", auto: true };
  sc.h[sc.mode].mode = "auto";
  sc.run = true;
  toast(`Auto Scale (トリガ CH${src}、時間軸 自動)`);
}

// ---------------------------------------------------------------------
// softkey menus / 画面上の操作
// ---------------------------------------------------------------------
const menuFor = createMenus({ inv, gens, connected: () => !!link, redraw, rerender, toast, setMenu, stepTdiv, autoScale });
function setMenu() {
  const [title, items] = menuFor(SC().menu);
  softkeys.set(title, items);
}

scope.onZoom = (dir) => stepTdiv(dir);
// FFT: 左右 = スパン (+1 で狭く)、上下 = dB/div (+1 で拡大)
scope.onFftZoom = (axis, dir) => {
  const fs = SC().fft;
  if (axis === "x") {
    const cur = frame && frame.fft ? frame.fft.fmax : FFT_SPANS[0];
    let i = FFT_SPANS.findIndex((v) => v >= cur * 0.999);
    if (i < 0) i = FFT_SPANS.length - 1;
    fs.span = FFT_SPANS[Math.min(Math.max(i - dir, 0), FFT_SPANS.length - 1)];
  } else {
    let i = FFT_DBDIV.indexOf(fs.dbDiv || 10);
    if (i < 0) i = 3;
    fs.dbDiv = FFT_DBDIV[Math.min(Math.max(i - dir, 0), FFT_DBDIV.length - 1)];
  }
  save();
  redraw();
};
scope.onTrigLevel = (v) => {
  const tr = SC().trig[SC().mode];
  tr.level = +v.toFixed(3);
  tr.auto = false;
  save();
  redraw();
};
scope.onTrigPos = (fr) => {
  SC().tpos[SC().mode] = fr;
  save();
  redraw();
};
scope.onRepaint = () => rerender();
scope.onCursor = (name, frac) => {
  SC().cur[name.toLowerCase()] = frac;
  save();
  rerender();
};

new ResizeObserver(rerender).observe($(".screen"));
{ const st0 = simInputs(); compute(st0, redraw); lastSig = signature(st0); }
setMenu();
render();

// ---------------------------------------------------------------------
// misc
// ---------------------------------------------------------------------
function log(text, cls) {
  const el = $("#log");
  const d = document.createElement("div");
  d.className = cls;
  d.textContent = (cls === "tx" ? "> " : cls === "rx" ? "< " : "! ") + text;
  el.append(d);
  while (el.childElementCount > 300) el.firstElementChild.remove();
  el.scrollTop = el.scrollHeight;
}

let toastTimer = 0;
function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("err", err);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && link && (!wakeLock || wakeLock.released)) {
    try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
  }
});

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
