// 操作アプリの「走行の画面」（S3 用、app/web/js/drive.js）を、ブラウザで実際に操作して確かめる。直線のレール → 円の順に、約 1 分
//
//   node tools/check_drive.mjs                    偽のボードで確かめる（機材はいらない）
//   node tools/check_drive.mjs --real             USB につないだ本物の S3 で確かめる（地上と台車。台車は模擬走行）
//   --part usb | --part view | --part bt          USB の分／画面の並びとグラフの分／Bluetooth の分だけ（同時に動かせる。--real では bt は使えない）
//   --shots <フォルダ>                            画面の画像を残す
//
// --real は firmware/s3/ports.local.ini の MAC からポートを探す。モニターは閉じ、インバーターは外しておくこと。
// 必要なもの: Node.js、playwright（--real では PlatformIO も）
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { realBoard } from "./board.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL = process.argv.includes("--real");
const SHOTS = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : "";
const PART = process.argv.includes("--part") ? process.argv[process.argv.indexOf("--part") + 1] : "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ng = 0;
const check = (name, ok, more = "") => { if (!ok) ng++; console.log(`${ok ? "OK" : "NG"}  ${name}${more !== "" ? `  (${more})` : ""}`); };

// ---------------- ボード（本物・偽物とも { write(text), onData, close() }） ----------------
// firmware/s3 の地上・台車のまね。状態の移り変わりと返事の形だけで、制御の中身は簡単なもの
async function fakeBoards() {
  const src = await readFile(path.join(ROOT, "firmware/s3/src/ground/params.h"), "utf8");
  const defs = [...src.matchAll(/^\s+X\((\w+),\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*"([^"]*)"\)/gm)]
    .map((m) => [m[1], ...m.slice(2, 5).map((v) => (v.trim() === "M_CEIL" ? 0.3 : +v)), m[5]]);
  const prm = Object.fromEntries(defs.map((d) => [d[0], d[1]]));
  const c = { on: false, x: 0, v: 0, mute: 0, rail: 0, simHall: 0, hall: 0, cal: 0, busy: 0, from: 0, placed: 0, wave: 76 };
  const g = { st: "OFF", fault: "NONE", dir: "FWD", f: 0, m: 0, ft: 0, mt: 0, deg: 0, vt: 0, xt: 0, sim: 0, after: "OFF", t: 0, arrived: 0, est: 0, xe: 0, ve: 0, legs: 0, back: [], beat: 0, old: false };
  const link = () => (!g.beat ? 0 : Date.now() - g.beat > prm.LINK_TIMEOUT ? 2 : 1);
  const line1 = () => prm.COURSE === 1, spare = (open) => prm.END_MM + (open ? prm.TAU_MM : 0);
  const lo = (open) => prm.L_CART_MM + spare(open), hi = (open) => prm.L_RAIL_MM - spare(open);
  const pos = () => +(c.on && (!c.simHall || (c.hall && c.placed)));
  const dev = {};
  const make = (role, cmd) => {
    let buf = "";
    dev[role] = { onData: () => {}, async close() {}, say: (s) => dev[role].onData(s + "\r\n"),
      write(t) { buf += t; for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); cmd(l) || dev[role].say(l === "ID" ? `OK ID MAGLEV-${role}` : `echo: ${l}`); } } };
  };
  const say = (s) => dev.ground.say(s), age = () => (Date.now() < c.mute ? 300 : 1.2);
  // 電気角と強さ：位置を見て走る間と MOVE は位置から、ほかは周波数から（inverter.cpp と同じ）
  const wave = () => {
    const ele = (x) => x / (2 * prm.TAU_MM) * 360 + prm.THETA_OFFSET, hz = (v) => v * 1000 / (2 * prm.TAU_MM), mod = (d) => ((d % 360) + 360) % 360;
    if (["SYNC", "GOTO", "STOPPING"].includes(g.st)) return { f: hz(c.v), th: mod(ele(c.x)), m: 0.05 * (Math.sign(c.v) || 1) };
    if (g.st === "MOVE") return { f: hz(g.ve), th: mod(ele(g.xe) - 90), m: g.mt };
    return { f: g.f, th: mod(g.deg), m: g.m };
  };
  // リレーで飛ばしているまとまり（sections.cpp）。台車の中心にいちばん近い境目をはさむ 2 つを使う
  const skipped = () => {
    if (!prm.RELAY || !["SYNC", "GOTO", "STOPPING"].includes(g.st)) return "000";
    const n = prm.N_SEC, k = Math.floor((c.x - prm.L_CART_MM / 2) / (prm.L_TRACK_MM / n) - 0.5), wrap = (i) => ((i % n) + n) % n;
    return ((1 << n) - 1 & ~(1 << wrap(k) | 1 << wrap(k + 1))).toString(16).toUpperCase().padStart(3, "0");
  };
  const sensAge = () => (Date.now() < c.mute ? Date.now() - c.muteAt : 40);
  const volts = () => [0, 1, 2, 3, 4, 5].map((k) => Math.round(1650 + 180 * Math.cos((c.x / c.wave - k / 6) * 2 * Math.PI))).join();
  // 母線（INA226）：シャントの電圧 1.304 mV（50 A のシャントと R010 の並列で 1 A）と 24.6 V。設定で電流の値が変わる
  const bus = () => { const e = prm.SHUNT_A ? 75 / prm.SHUNT_A : 0, o = prm.R_INA, r = e && o ? e * o / (e + o) : e || o, i = g.noIna || !r ? 0 : 1.3043 / r * prm.I_BUS_CAL, v = g.noIna ? 0 : 24.6;
    return `ina=${+!g.noIna} ibus=${i.toFixed(3)} ibus_max=${(i * 1.2).toFixed(3)} vbus=${v.toFixed(2)} pbus=${(i * v).toFixed(2)}`; };
  const status = () => { const w = wave(); say(`OK INV state=${g.st} f=${w.f.toFixed(3)} ftgt=${g.ft} m=${w.m.toFixed(4)} mtgt=${g.mt} mlim=0.1000 theta=${w.th.toFixed(1)} dir=${g.dir} ` +
    `sd=${["OFF", "FAULT"].includes(g.st) ? 0 : 1} estop=0 fault=${g.fault} pos=${pos()} x=${(line1() ? c.x : ((c.x % 3000) + 3000) % 3000).toFixed(2)} lap=${line1() ? 0 : Math.floor(c.x / 3000)} ` +
    `v=${c.v.toFixed(3)} vref=${g.ve} xtgt=${g.xt} age_ms=${age()} sim=${g.sim} relay=${skipped()} relay_late=0 est=${g.est} xest=${g.xe.toFixed(1)} legs=${g.legs} xlo=${lo()} xhi=${hi()}${g.old ? "" : ` link=${link()} sens_ms=${sensAge()} estop_s=${g.pressed ? Math.round((Date.now() - g.pressed) / 1000) : -1} ctrl_us=31 ctrl_max_us=74 rssi=${age() > 20 ? "0.0" : "-52.4"} gap_ms=${age() > 20 ? "300.0" : "3.2"} chip_c=41.5 bridge_c=47.8 ${bus()}`}`); };
  const off = (st) => { g.st = st; g.f = g.m = g.ft = g.mt = 0; g.arrived = g.ve = g.legs = 0; };
  const trip = (why) => { off("FAULT"); g.fault = why; say(`EVT INV FAULT ${why}`); status(); };
  const err = (s) => (say(`ERR INV ${s}`), true);
  // 無線のチャンネル（radio.cpp の tune と printChannel）。6 がすいているとき
  const chan = () => `ch=${g.ch || 6} busy=0 t1=${g.ch ? 0 : 1402} t6=${g.ch ? 0 : 1333} t11=${g.ch ? 0 : 2143}`;
  const tune = (ch) => { g.ch = ch; c.muteAt = Date.now(); c.mute = c.muteAt + (ch ? 20 : 800); setTimeout(() => say(`EVT INV CHANNEL ${chan()}`), ch ? 20 : 800); };
  const line = (n) => { const d = defs.find((x) => x[0] === n); return `PRM ${n}=${prm[n]} def=${d[1]} min=${d[2]} max=${d[3]} unit=${d[4]}`; };
  make("ground", (l) => {
    const a = l.trim().split(/\s+/);
    if (a[0] !== "INV") return false;
    const live = !["OFF", "FAULT"].includes(g.st), sync = ["SYNC", "GOTO", "STOPPING"].includes(g.st);
    switch (a[1]) {
      case "BEAT": g.beat = Date.now(); return true;
      case "SENS":
        say(`OK INV SENS age_ms=${sensAge()} hall=${c.hall} hcal=${c.cal} hbusy=${c.busy} hread=1 hsim=${c.simHall} v=${volts()} amp=${c.hall ? "1.00" : "0.00"} ` +
          `imu=${+!c.noImu} ion=0 ical=1 clip=0 rate=0.31 yaw=12.5 acc=0.010,-0.020,0.998 temp=28.4 err=0${g.old ? "" : " chip=45.1"}`);
        return true;
      case "GET": if (a[2]) say(line(a[2])); else defs.forEach((d) => say(line(d[0]))); say("OK INV GET"); return true;
      case "SET": {
        const d = defs.find((x) => x[0] === a[2]);
        if (live && g.st !== "IDLE") return err("stop first");
        if (!(+a[3] >= d[2] && +a[3] <= d[3])) return err(`${a[2]} out of range ${d[2]}-${d[3]}`);
        if (a[2] === "CHANNEL" && ![0, 1, 6, 11].includes(+a[3])) return err("CHANNEL must be 0, 1, 6 or 11");
        if (a[2] === "CHANNEL" && live) return err("disable first");
        prm[a[2]] = +a[3]; say(line(a[2])); say(`OK INV SET ${a[2]}`);
        if (a[2] === "CHANNEL") tune(+a[3]);
        return true;
      }
      case "CHANNEL":
        if (!a[2]) return say(`OK INV CHANNEL ${chan()}`), true;
        if (live) return err("disable first");
        say("OK INV CHANNEL FIND"); tune(0); return true;
      case "DEFAULTS": defs.forEach((d) => (prm[d[0]] = d[1])); say("OK INV DEFAULTS"); return true;
      case "SAVE": say("OK INV SAVE"); return true;
      case "SIM": g.sim = +a[2]; break;
      case "DIR": if (live && g.st !== "IDLE") return err("stop first"); g.dir = a[2]; break;
      case "ENABLE": if (link() === 2) return err("no beat from the app"); if (g.st === "FAULT") return err("fault (INV RESET first)"); if (g.st === "OFF") { g.st = "PRECHARGE"; g.t = Date.now(); g.fault = "NONE"; } break;
      case "RESET": if (g.st === "FAULT") { g.st = "OFF"; g.fault = "NONE"; } break;
      case "ESTOP": trip("CMD"); return true;
      case "REC": {   // 中身が空の記録（自動校正が、使えない記録で止まることを見る）
        if (!a[2]) { say("REC RUN id=1 n=200 lost=0 sens=2 sens_lost=0 ago_s=1.0 why=NONE"); say(`OK INV REC ver=fake0000 ok=1 busy=0 cap=200000 states=OFF,PRECHARGE,IDLE,RUN,DC,SYNC,GOTO,MOVE,STOPPING,RAMPDOWN,FAULT`); return true; }
        const at = +a[4], k = Math.min(+a[5], Math.floor(((a[2] === "GET" ? 200 : 2) - at) / +(a[6] || 1))), b = Buffer.alloc(32 * Math.max(0, k));
        for (let i = 0; i < k; i++) b.writeUInt32LE((at + i * +(a[6] || 1)) * 1000, i * 32);
        if (k > 0) say(`REC ${a[3]} ${at} ${k} ${b.toString("base64")}`);
        say(`OK INV REC ${a[2]} id=${a[3]} from=${at} step=${a[6] || 1} n=${Math.max(0, k)}`); return true;
      }
      case "DISABLE": case "STOP":
        g.after = a[1] === "STOP" ? "IDLE" : "OFF";
        if (g.hold) { g.hold = 0; off(g.after); break; }
        if (sync) { g.st = "STOPPING"; g.vt = 0; } else if (["RUN", "DC"].includes(g.st)) { g.st = "RAMPDOWN"; g.mt = 0; } else if (g.st !== "FAULT") off("OFF");
        break;
      case "RUN": g.st = "RUN"; g.ft = +a[2]; g.mt = +a[3]; break;
      case "DC": g.st = "DC"; g.deg = +a[2]; g.mt = +a[3]; break;
      case "CAL": prm.THETA_OFFSET = 87.5; say("OK INV CAL THETA_OFFSET=87.50"); return true;
      case "SPEED": case "GOTO":
        if (g.st !== "IDLE" && !sync) return err("not ready (enable / stop first)");
        if (!pos()) return err("cart not ready (POS)");
        if (+c.on !== g.sim) return err("cart not ready (SIM)");
        g.est = 0; g.back = [];
        if (a[1] === "SPEED") { g.st = "SYNC"; g.vt = +a[2] / 3.6 * (g.dir === "REV" ? -1 : 1); } else {
          if (line1()) {
            if (!(+a[2] >= lo() && +a[2] <= hi())) return err(`mm out of range ${lo()}-${hi()}`);
            for (let i = 0; i < (a[3] === "BACK" ? +a[4] : 0) * 2 - 1; i++) g.back.push(i % 2 ? +a[2] : c.x);
            g.st = "GOTO"; g.arrived = 0; g.xt = +a[2]; break;
          }
          const d = +a[2] - (((c.x % 3000) + 3000) % 3000);
          g.st = "GOTO"; g.arrived = 0; g.xt = c.x + d - 3000 * Math.round(d / 3000);
        }
        break;
      case "MOVE":
        if (g.st !== "IDLE") return err("not ready (enable / stop first)");
        if (!g.est) return err("place the cart first (INV PLACE)");
        if (!(+a[2] >= lo(1) && +a[2] <= hi(1))) return err(`mm out of range ${lo(1)}-${hi(1)}`);
        Object.assign(g, { st: "MOVE", from: g.xe, xt: +a[2], vm: +a[3] / 3.6, legs: Math.max(1, 2 * +(a[5] || 0)), t: Date.now(), mt: +a[4] });
        break;
      case "PLACE": g.est = 1; g.xe = +a[2]; if (g.lose) { say(`CART ERR not delivered (PLACE ${a[2]})`); break; } setTimeout(() => cartCmd(`PLACE ${a[2]}`, (t) => say(`CART ${t}`)), 5); break;
      case "CART": say("OK INV CART sent"); if (g.lose) return say(`CART ERR not delivered (${a.slice(2).join(" ")})`), true; setTimeout(() => { const t = a.slice(2).join(" "); cartCmd(t, (x) => say(`CART ${x}`)) || say(`CART ERR unknown command ${t}`); }, 5); return true;
    }
    status();
    return true;
  });
  // 台車のコマンド。USB と、地上からの無線（INV CART）の両方から使う
  function cartCmd(l, out) {
    const a = l.trim().split(/\s+/), used = () => c.on && c.simHall && c.hall;
    if (a[0] === "PLACE") {
      if (c.on) c.x = +a[1];
      c.placed = +!!(c.hall && c.simHall);
      out(`OK PLACE x=${a[1]} hall=${+!!used()} ok=${used() ? c.placed : +c.on}`);
    } else if (a[0] === "SIM") {
      if (a[1] === "1") Object.assign(c, { on: true, x: c.rail ? prm.L_CART_MM : 0, v: 0 });
      if (a[1] === "0") c.on = false;
      if (a[1] === "RAIL") c.rail = +a[2];
      if (a[1] === "CART") { if (c.oldSim) return out("ERR SIM usage: SIM 0|1|POS"), true; c.car = a.slice(2).join(" "); }
      if (a[1] === "HALL") Object.assign(c, { simHall: +a[2], hall: 0, cal: 0, busy: 0, placed: 0 });
      if (a[1] === "MUTE") [c.mute, c.muteAt] = [Date.now() + +a[2], Date.now()];
      out(`OK SIM on=${+c.on} rail=${c.rail} hits=0 hall=${c.simHall}`);
    } else if (a[0] === "HALL") {
      if (a[1] === "WAVE") c.wave = +a[2];
      if (a[1] === "CAL" && a[2] === "1") { c.busy = 1; c.from = c.x; }
      if (a[1] === "CAL" && a[2] === "0") {
        if (!c.simHall) return out("ERR HALL signal too small n=2 h=3 mV"), true;
        if (Math.abs(c.x - c.from) < c.wave * 0.95) return c.busy = 0, out("ERR HALL move more than one wave"), true;
        c.busy = 0; c.cal = 1;
      }
      if (a[1] === "1" && !c.cal) return out("ERR HALL not calibrated"), true;
      if (a[1] === "0" || a[1] === "1") c.hall = +a[1];
      out(`OK HALL on=${c.hall} cal=${c.cal} busy=${c.busy} pos=${c.placed} x=${c.x.toFixed(1)} v=1650,1700,1580,1620,1710,1690 amp=1.00 wave=${c.wave.toFixed(2)} h=${c.cal ? "210,190,205,185,220,195" : "0,0,0,0,0,0"} sign=${c.back ? -1 : 1} moved=${((c.x - c.from) / c.wave).toFixed(2)} us=130 bridge=0 read=1`);
    } else return false;
    return true;
  }
  make("cart", (l) => cartCmd(l, dev.cart.say));
  make("bridge", () => false);
  let t0 = Date.now();
  setInterval(() => {
    const now = Date.now(), dt = (now - t0) / 1000; t0 = now;
    const to = (v, w, r) => (v < w ? Math.min(w, v + r * dt) : Math.max(w, v - r * dt));
    if (!["OFF", "FAULT", "STOPPING", "RAMPDOWN"].includes(g.st) && link() === 2) {
      if (["SYNC", "GOTO"].includes(g.st)) { g.st = "STOPPING"; g.vt = 0; } else off("OFF");
      g.fault = "LINK"; say("EVT INV LINK LOST"); status();
    }
    if (g.st === "PRECHARGE" && now - g.t > 10) g.st = "IDLE";
    if (g.st === "RUN") { g.f = to(g.f, g.ft, 50); g.deg += 360 * g.f * dt * (g.dir === "REV" ? -1 : 1); }
    if (["RUN", "DC", "RAMPDOWN"].includes(g.st)) g.m = to(g.m, Math.min(g.mt, 0.1), 2);
    if (g.hold && now - g.hold > prm.HOLD_TIMEOUT) { g.hold = 0; off("OFF"); status(); }
    if (g.st === "RAMPDOWN" && !g.m) { off(g.after); status(); }
    if (["SYNC", "GOTO", "STOPPING"].includes(g.st) && age() > 20) trip("RADIO");
    if (g.st === "GOTO") {
      const e = (g.xt - c.x) / 1000;
      g.vt = Math.sign(e) * Math.min(1, Math.abs(e) * 5);
      if (g.back.length && Math.abs(e) < 0.002) g.xt = g.back.shift();
      else if (!g.arrived && Math.abs(e) < 0.002) { g.arrived = now; say(`EVT INV ARRIVED err_mm=${(e * 1000).toFixed(2)}`); }
      if (g.arrived && now - g.arrived > 1000) { off("OFF"); say("EVT INV HOLD END"); status(); }
    }
    if (g.st === "SYNC" && line1()) {
      const room = (g.vt > 0 ? hi() - c.x : c.x - lo()) / 1000;
      if (g.vt && room < 0.003) { g.st = "STOPPING"; g.vt = 0; say(`EVT INV END x=${c.x.toFixed(1)}`); }
    }
    if (g.st === "MOVE" && !g.hold && now - g.t > 400) {
      const e = g.xt - g.xe, d = g.vm * dt * 1000;
      g.ve = Math.sign(e) * g.vm;
      if (Math.abs(e) > d) g.xe += Math.sign(e) * d;
      else if (g.xe = g.xt, --g.legs) [g.xt, g.from] = [g.from, g.xt];
      else { if (c.on) c.x = g.xe; say(`EVT INV MOVED x=${g.xe.toFixed(1)}`); if (prm.HOLD_TIMEOUT > 3000) { g.hold = now; g.ve = 0; g.legs = 1; } else { off("OFF"); status(); } }
      if (c.on) c.x = g.xe;
    }
    if (g.st === "SYNC" && line1()) g.lim = Math.sign(g.vt) * Math.min(Math.abs(g.vt), Math.max(0, (g.vt > 0 ? hi() - c.x : c.x - lo()) / 1000) * 5); else g.lim = g.vt;
    c.v = to(c.v, ["SYNC", "GOTO", "STOPPING"].includes(g.st) ? g.lim : 0, g.st === "GOTO" || line1() ? 20 : 3);
    c.x += c.v * dt * 1000;
    if (g.st === "STOPPING" && !c.v) { off(g.after || "OFF"); status(); }
  }, 5).unref();
  dev.ground.old = (v) => { g.old = v; };
  dev.ground.press = (ago = 0) => { g.pressed = Date.now() - ago * 1000; };   // 人が非常停止スイッチを押して戻した
  dev.cart.back = (v) => { c.back = v; };     // 台車が逆へ動く
  dev.ground.lose = (v) => { g.lose = v; };   // 台車への命令が届かない
  dev.ground.noImu = (v) => { c.noImu = v; };
  dev.ground.noIna = (v) => { g.noIna = v; };
  dev.cart.car = () => c.car;
  dev.cart.oldSim = (v) => { c.oldSim = v; };
  return dev;
}

// ---------------- ブラウザの中の偽の Web Serial。window.__pick で選んだボードにつながる ----------------
function fakeSerial() {
  window.__pick = "ground"; window.__signals = []; window.__open = {};
  window.__push = (role, text) => window.__open[role]?.enqueue(new TextEncoder().encode(text));
  const port = (role) => ({
    getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
    async open() {
      this.readable = new ReadableStream({ start: (c) => { window.__open[role] = c; }, cancel: () => { delete window.__open[role]; } });
      this.writable = new WritableStream({ write: (u8) => window.__write(role, new TextDecoder().decode(u8)) });
    },
    async setSignals(s) { window.__signals.push(JSON.stringify(s)); },
    async close() { delete window.__open[role]; },
  });
  Object.defineProperty(navigator, "serial", { configurable: true, value: { requestPort: async () => port(window.__pick) } });
}

// 偽の Web Bluetooth。通信用の S3（src/bridge）のまね：暗証番号が合ったら、地上のボードと中継する
function fakeBluetooth() {
  const bt = (window.__bt = { key: "246810", authed: false, open: false, stall: false, log: [] });
  let sink = null, dev = null, buf = "";
  class Tx extends EventTarget { async startNotifications() { sink = this; } }
  const emit = (t) => {
    const v = new TextEncoder().encode(t);
    for (let i = 0; i < v.length; i += 244) { sink.value = new DataView(v.slice(i, i + 244).buffer); sink.dispatchEvent(new Event("characteristicvaluechanged")); }
  };
  bt.push = (t) => { if (bt.open && bt.authed) emit(t); };
  bt.drop = () => { if (!bt.open) return; bt.open = false; const was = bt.authed; bt.authed = false; if (was) window.__write("ground", "INV DISABLE\n"); dev.dispatchEvent(new Event("gattserverdisconnected")); };
  const line = (l) => {
    if (!l) return;
    if (!bt.authed) {
      if (l === `KEY ${bt.key}`) { bt.authed = true; emit("OK KEY\nEVT BRIDGE GROUND 1\n"); } else { emit("ERR KEY wrong\n"); const n = bt.n; setTimeout(() => n === bt.n && bt.drop(), 50); }
    } else if (l === "BYE") { bt.log.push(l); bt.drop(); } else window.__write("ground", l + "\n");
  };
  const rx = { async writeValueWithoutResponse(u8) {
    if (!bt.open) throw new DOMException("GATT Server is disconnected", "NetworkError");
    while (bt.stall) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 5));
    if (!bt.open) return;                        // 送っている間に切れたら、届かない
    buf += new TextDecoder().decode(u8);
    for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); line(l); }
  } };
  const tx = new Tx();
  dev = new EventTarget();
  dev.gatt = { async connect() { bt.open = true; bt.n = (bt.n || 0) + 1; buf = ""; return { getPrimaryService: async () => ({ getCharacteristic: async (u) => (u.startsWith("d7172213") ? rx : tx) }) }; }, disconnect: () => bt.drop() };
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev } });
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const web = path.join(ROOT, "app/web");
const srv = createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  try { const b = await readFile(path.join(web, p === "/" ? "index.html" : p)); res.writeHead(200, { "content-type": MIME[path.extname(p) || ".html"] }).end(b); } catch { res.writeHead(404).end(); }
});
await new Promise((r) => srv.listen(0, r));

const boards = REAL ? { ground: realBoard("ground"), cart: realBoard("cart"), bridge: realBoard("bridge") } : await fakeBoards();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const tx = [], errors = [], dialogs = [];
let sensTx = 0;       // INV SENS を送った回数
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const answers = [];   // prompt() への答え
page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(d.type() === "prompt" ? answers.shift() ?? "" : undefined); });
await page.exposeFunction("__write", (role, text) => { if (role === "ground") { sensTx += text.includes("INV SENS"); tx.push(...text.split("\n").filter((l) => l && !["INV STATUS", "INV SENS", "INV BEAT"].includes(l))); } boards[role].write(text); });
let cartLine = "";
for (const [role, b] of Object.entries(boards)) b.onData = (t) => { if (role === "cart") cartLine = t; page.evaluate(([r, x]) => { if (r === "ground") window.__bt?.push(x); window.__push?.(r, x); }, [role, t]).catch(() => {}); };
await page.addInitScript(fakeSerial);
if (!REAL) await page.addInitScript(fakeBluetooth);
await page.goto(`http://localhost:${srv.address().port}/`);

const text = (s) => page.locator(s).first().textContent();
const state = () => text(".d-state");
const until = async (f, ms = 3000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(20)) if (await f()) return true; return false; };
const isState = (s, ms) => until(async () => (await state()) === s, ms);
const toast = (re, ms) => until(async () => re.test(await text("#toast")), ms);
// 押せないままなら、画面に出ている理由を付けて終わる
const click = (s) => page.locator(s).first().click({ timeout: 10000 }).catch(async (e) => {
  const now = await page.evaluate(() => [".d-state", ".d-radio", ".d-what", ".d-how", "#toast"].map((q) => document.querySelector(q)?.textContent).join(" / "));
  console.log(`NG  ${s} を押せない  (${now})`); throw e;
});
const fill = async (s, v) => { await page.locator(s).fill(String(v)); await page.locator(s).blur(); };
const cart = (s) => boards.cart.write(s + "\n");
const connect = (role) => page.evaluate((r) => { window.__pick = r; document.querySelector("#connect").click(); }, role);
const OFF = "停止（出力なし）";
// コイルの電流（data-v。上限を 1、＋ が N）と、描いた磁力線の点の数
const coils = () => page.locator(".c-coil").evaluateAll((e) => e.map((x) => +x.dataset.v));
// （ページを長く止めると、アプリの合図が途切れて台車が止まる。filter() では 0.2 秒かかったので、for で数える）
const ink = () => page.evaluate(() => {
  const c = document.querySelector(".d-field"), d = c.getContext("2d").getImageData(0, 0, c.width || 1, c.height || 1).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) n += d[i] > 40;
  return n;
});
// 図の色の数：赤（N）・青（S）・灰色（磁力線）
const hues = () => page.evaluate(() => {
  const c = document.querySelector(".d-field"), d = c.getContext("2d").getImageData(0, 0, c.width || 1, c.height || 1).data, n = { red: 0, blue: 0, gray: 0 };
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40) { const k = d[i] - d[i + 2]; n[k > 60 ? "red" : k < -60 ? "blue" : "gray"]++; }
  return n;
});
// 磁界の進む向き：0.4 秒の間に、3 相の値から求めた電気角がどれだけ増えたか [°]
const turn = () => page.evaluate(async () => {
  const deg = () => { const [u, v, w] = [...document.querySelectorAll(".c-coil")].slice(0, 3).map((e) => +e.dataset.v); return Math.atan2(u * Math.sqrt(3), v - w) * 180 / Math.PI; };
  let sum = 0, was = deg();
  for (const t = performance.now(); performance.now() - t < 400;) { await new Promise(requestAnimationFrame); const d = deg(); sum += d - was - 360 * Math.round((d - was) / 360); was = d; }
  return Math.round(sum);
});
const nParam = [...(await readFile(path.join(ROOT, "firmware/s3/src/ground/params.h"), "utf8")).matchAll(/^\s+X\(\w+,/gm)].length;
const move = async (mm, trips = 0, kmh = 2) => { await fill('[data-k="mTarget"]', mm); await fill('[data-k="mSpeed"]', kmh); await fill('[data-k="trips"]', trips); await click(".d-mv"); };
const shot = async (name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

if (REAL) {   // 前の試験で残った設定・置いた位置を消すため、地上を再起動してから始める
  await sleep(1200); cart("SIM HALL 0"); cart("SIM 0");
  boards.ground.write("\nINV DISABLE\nreboot\n"); await sleep(5000);
  boards.ground.write("\nINV DEFAULTS\n"); await sleep(300);
}

if (!PART || PART === "usb") {
// 引っかかりの表は、アプリと模擬の台車で同じ
const cog = async (f, re) => (await readFile(path.join(ROOT, f), "utf8")).match(re)[1].match(/-?\d+/g).join();
check("引っかかりの表が、アプリと台車のプログラムで同じ", await cog("app/web/js/slip.js", /COG = \[([^\]]+)\]/) === await cog("firmware/s3/src/cart/sim.cpp", /COG\[COG_N\] = \{([^}]+)\}/));
// 1. 接続
await connect("ground");
check("つなぐと走行の画面になる", await isState(OFF) && !(await page.locator(".inst").isVisible()));
check("信号線: RTS を先に、別々に下げる（S3 をリセットしない）", (await page.evaluate(() => window.__signals.join())) === '{"requestToSend":false},{"dataTerminalReady":false}');
await until(async () => (await page.locator(".d-param").count()) > 0);
check("設定に全部のパラメータが出る", (await page.locator(".d-param").count()) === nParam, `${await page.locator(".d-param").count()} / ${nParam}`);
check("説明のないパラメータがない", !(await text(".d-params")).includes("その他"));

// コイルとセンサーの表示
check("直線のコース図に、コイルが 9 個出る", await until(async () => (await coils()).length === 9) && (await page.locator(".c-phase").allTextContents()).join("") === "UVWUVWUVW");
check("出力が OFF なら、磁界を描かない", await ink() === 0 && (await coils()).every((v) => !v) && /流れていない/.test(await text(".d-power")));
check("センサーの値が出る", await until(async () => (await text(".s-age")) === "今の値") && /使っていない/.test(await text(".s-hall")), `${await text(".s-hall")} / IMU ${await text(".s-imu")}`);
if (!REAL) {
  check("IMU の値が出る", await text(".s-imu") === "正常" && await text(".s-yaw") === "12.5" && await text(".s-az") === "1.00" && await text(".s-temp") === "28.4");
  boards.ground.noImu(true);
  check("IMU がなければ「見つからない」と出て、値を出さない", await until(async () => (await text(".s-imu")) === "見つからない") && await text(".s-yaw") === "–" && !(await page.locator(".d-alert").isVisible()));
  boards.ground.noImu(false);
}
await click(".d-sens summary"); await sleep(400);
{ const n = sensTx; await sleep(700); check("閉じても、グラフに温度を出している間は、センサーの値を聞く", sensTx > n); }
await page.locator('.t-win[data-i="5"] .t-kind').selectOption("us"); await sleep(400);
const quiet = sensTx; await sleep(700);
check("閉じている間は、センサーの値を聞かない", sensTx === quiet);
await click(".d-sens summary");
check("開くと、また聞く", await until(() => sensTx > quiet + 1));
await page.locator('.t-win[data-i="5"] .t-kind').selectOption("temp");

// 2. 直線：位置を教える前・位置がないときは、出力を入れない
const X = async () => parseFloat((await text(".d-x")).replace("約", ""));
const idle = () => until(async () => (await text(".d-v")) === "0.0", 6000);
check("最初は直線のコース", await until(async () => (await page.locator(".drive.line").count()) === 1) && await page.locator(".d-open").isVisible() && !(await page.locator(".d-run").isVisible()));
tx.length = 0;
await click(".d-mv");
check("置いた位置を教えないと動かさない", await toast(/先に「位置合わせ」/) && !tx.length, tx.join());
await click('.d-mode [data-v="hall"]');
check("センサーありに切り替えると、走行と位置決めが出る", await page.locator(".d-run").isVisible() && await page.locator(".d-goto").isVisible() && !(await page.locator(".d-open").isVisible()));
await click(".d-go");
check("位置がないと走らせない", await toast(/位置を測れていません|無線が届いて/) && !tx.length, tx.join());

if (!REAL) {   // 自動校正は、非常停止を押して戻すまで始められない（実機のとき）
  await click(".d-auto summary");
  check("自動校正：非常停止を押すまで始められない", /先に、非常停止スイッチ/.test(await text(".d-aready")) && !(await page.locator(".d-acal").isEnabled()), await text(".d-aready"));
  boards.ground.press(); await until(async () => page.locator(".d-acal").isEnabled());
  check("押して戻すと、始められる", /● 非常停止を確認/.test(await text(".d-aready")) && await page.locator(".d-acal").isEnabled(), await text(".d-aready"));
  boards.ground.press(200); await sleep(400);
  check("2 分を過ぎると、もう一度押すまで始められない", !(await page.locator(".d-acal").isEnabled()));
}

// 3. 直線・センサーなし（模擬走行の台車で、本当に動いたかも見る）
await click('.d-mode [data-v="open"]');
await fill(".d-here", 320);
await click(".d-test summary");
if (!REAL) {
  boards.cart.oldSim(true); await click(".d-simon");
  check("台車のプログラムが古ければ、模擬の台車が強めに動くと知らせる", await toast(/台車のプログラムが古い/));
  await until(() => page.locator(".d-simon").isChecked()); await click(".d-simon"); await until(async () => !(await page.locator(".d-simon").isChecked()));
  boards.cart.oldSim(false);
}
await click(".d-simon");
check("模擬走行を始める", await until(async () => (await text(".d-radio")) === "無線 OK" && await X() === 320), `${await text(".d-radio")} ${await text(".d-x")}`);
if (!REAL) check("模擬の台車に、試験用レールの計算値を送る", boards.cart.car() === "0.3 0.3 0.16 1.3 1", boards.cart.car());

// 脱調の見込み：条件を変えると変わる。出ている直し方のとおりにすると、余裕ありになる
const FORE = ".d-open .d-fore";
// 文字と印は 1 回でまとめて読む。分けて読むと、途中で表示が切り替わったときに「計算中」を結果として受け取ることがある
const fore = async (re) => {
  let t = "", old;
  await until(async () => { [t, old] = await page.locator(FORE).evaluate((e) => [e.textContent, e.classList.contains("old")]); return re.test(t) && !/計算中/.test(t) && !old; }, 5000);
  return t;
};
const setParam = async (k, v) => { await click(".d-set summary"); await fill(`.d-param[data-name="${k}"] input`, v); await until(async () => +(await page.inputValue(`.d-param[data-name="${k}"] input`)) === v); await click(".d-set summary"); };
await fill('[data-k="mTarget"]', 500); await fill('[data-k="mSpeed"]', 2);
let said = await fore(/動かない/), fix = said.match(/強さ（振幅 m）を ([\d.]+) 以上/);
check("強さ 0.1 では「動かない」と出て、直し方も出る", /^■ 動かない/.test(said) && !!fix, said);
await fill('[data-k="mM"]', fix ? fix[1] : 0.2);
said = await fore(/ぎりぎり/);
check("　その強さにすると動くが、V_DROP が 0 のうちは「ぎりぎり」で、測るように勧める", /^▲ ぎりぎり.*V_DROP を測って入れる/.test(said), said);
await setParam("V_DROP", 1);
said = await fore(/余裕あり 台車/);
check("　V_DROP を入れると「余裕あり」になる", /^● 余裕あり.*計算値/.test(said), said);
await fill('[data-k="mM"]', 0.3); await setParam("ACC_OPEN", 4);
said = await fore(/脱調しそう/); fix = said.match(/加速（ACC_OPEN）を ([\d.]+) m/);
check("加速を 4 m/s² にすると「脱調しそう」と出て、直し方も出る", /^■ 脱調しそう/.test(said) && !!fix, said);
check("　設定の所にも、同じ見込みが出る", (await text(".d-set .d-fore")) === said && /320 → 500 mm、2 km\/h、強さ 0.3/.test(await text(".d-forefor")), await text(".d-forefor"));
await setParam("ACC_OPEN", fix ? +fix[1] : 1);
said = await fore(/余裕あり 台車/);
check("　その加速にすると「余裕あり」になる", /^● 余裕あり/.test(said), said);
await setParam("ACC_OPEN", 0.5); await fore(/余裕あり 台車/);
await move(650);
check("動かせる範囲の外は断る", await toast(/目標は 315〜600 mm/), await text("#toast"));
await move(500);
check("センサーなしで動かす（確認が 1 回出る）", await isState("センサーなしで移動中") && dialogs.length === 1);
check("動かす間、コイルの磁界を描く", await until(async () => await ink() > 500) && /A.*mT.*計算値/.test(await text(".d-power")), await text(".d-power"));
const hue = await hues();
check("ふだんはカラーで、磁力線は出ない", hue.red > 500 && hue.blue > 500 && hue.gray < (hue.red + hue.blue) / 40 && await page.locator('.d-look .sel[data-v="color"]').count() === 1, JSON.stringify(hue));
await shot("直線_センサーなし_1280x800");
check("着いたら知らせる", await toast(/目標まで動かしました/, 8000) && await isState(OFF, 4000));
check("台車が目標にいる", Math.abs(await X() - 500) <= 8, `${await text(".d-x")} mm`);
await move(360, 1);
await isState("センサーなしで移動中");
check("往復して、元の位置に戻る", await toast(/目標まで動かしました/, 12000) && await isState(OFF, 4000) && Math.abs(await X() - 500) <= 8, `${await text(".d-x")} mm`);
await move(360, 0, 0.3);
await isState("センサーなしで移動中");
await click('.d-look [data-v="lines"]');
check("「磁力線」を選ぶと、色を塗らずに線で描く", await until(async () => { const n = await hues(); return n.gray > 500 && !n.red && !n.blue; }, 500), JSON.stringify(await hues()));
await click('.d-look [data-v="color"]');
check("「カラー」に戻すと、線が消える", await until(async () => { const n = await hues(); return n.red > 500 && n.blue > 500 && n.gray < (n.red + n.blue) / 40; }, 500), JSON.stringify(await hues()));
await until(async () => await X() < 480, 6000);   // 引き寄せ（約 1.6 秒）の後、動き始めてから止める
await click(".d-open .d-stop");
check("途中で止められる", await isState(OFF, 4000) && await X() > 361 && await X() < 499, `${await text(".d-x")} mm`);
await idle();
await click(".d-set-here"); await until(async () => await X() === 320);
await fill('[data-k="mTarget"]', 500); await fill('[data-k="mSpeed"]', 2); await setParam("ACC_OPEN", 4); await fore(/脱調しそう/);
dialogs.length = 0; await page.evaluate(() => { document.querySelector("#toast").textContent = ""; });   // 前の移動の知らせを消しておく
await move(500); await isState("センサーなしで移動中");
said = await text(FORE);
check("動いている間も、動かす前の見込みが見える", /^■ 脱調しそう/.test(said) && await page.locator(FORE).isVisible(), said);
await fill('[data-k="mSpeed"]', 6); await sleep(500);
check("動いている間は、見込みを計算し直さない", await state() === "センサーなしで移動中" && (await text(FORE)) === said && !(await page.locator(`${FORE}.old`).count()), await text(FORE));
check("「脱調しそう」でも、確認は出さずに動かせる", await toast(/目標まで動かしました/, 8000) && await isState(OFF, 4000) && !dialogs.length);
if (REAL) check("　模擬の台車も、本当に脱調する（1 波以上ずれる）", Math.abs(await X() - 500) > 57, `${await text(".d-x")} mm`);
await idle(); await setParam("ACC_OPEN", 0.5); await fill('[data-k="mSpeed"]', 2);

// 4. 直線・位置を見ながら（端の手前で自分で止まる）
await click(".d-set-here"); await sleep(200);
await click('.d-mode [data-v="hall"]');
await fill(".d-speed", 3);
await click('.d-dir [data-v="FWD"]');
await click(".d-go");
check("端の手前で、自分で止まって知らせる", await toast(/レールの端の手前/, 6000) && await isState(OFF, 4000));
await idle();
check("止まった位置が、先頭の入ってよい範囲の中", await X() <= 658 && await X() > 625, `${await text(".d-x")} mm`);
await page.locator(".d-course").scrollIntoViewIfNeeded();
const rail = await page.locator(".d-course").boundingBox();
await page.mouse.click(rail.x + rail.width * (30 + 740 * 0.6) / 800, rail.y + rail.height * 138 / 262);
check("コース図をタップすると目標になる", Math.abs(+(await page.inputValue(".d-target")) - 412) <= 5, await page.inputValue(".d-target"));
await fill(".d-back", 1);
await click(".d-move");
check("運んで、元の位置に戻る（往復）", await isState("位置決め中") && await toast(/着きました/, 12000) && await isState(OFF, 6000) && await X() > 625, `${await text(".d-x")} mm`);
await fill(".d-back", 0);

// 5. ホールセンサー（模擬）：校正 → 使う → 位置合わせ → 位置決め
if (!REAL) {
  boards.ground.lose(true);
  await click(".d-simhall");
  check("台車に命令が届かなければ知らせて、チェックを元に戻す", await toast(/台車に命令が届きませんでした/) && await until(async () => !(await page.locator(".d-simhall").isChecked())));
  await click(".d-set-here");
  check("置いた位置が届かなければ知らせる", await toast(/置いた位置が台車に届きませんでした/));
  boards.ground.lose(false);
}
await click(".d-simhall");
check("模擬のホールセンサーに切り替えると、位置なしになる", await until(async () => (await text(".d-radio")) === "位置なし"));
await click(".d-hon");
check("校正の前は使えない", await toast(/先にホールセンサーの校正/));
await fill('[data-k="wave"]', 76);
await click(".d-hcal1");
check("校正を始める", await toast(/校正中です/));
await click('.d-mode [data-v="open"]');
await fill(".d-here", 320); await click(".d-set-here"); await sleep(300);
await move(500);
await toast(/目標まで動かしました/, 8000); await isState(OFF, 4000);
await click(".d-hcal0");
check("動かした後に、校正を終える", await toast(/校正しました/), await text("#toast"));
await click(".d-hon");
check("使う", await toast(/ホールセンサーを使います/) && await until(async () => /^使用中・位置なし・模擬の値$/.test(await text(".s-hall"))), await text(".s-hall"));
await fill(".d-here", 500); await click(".d-set-here");
check("位置合わせをすると、位置が決まる", await toast(/位置を合わせました/) && await until(async () => (await text(".d-radio")) === "無線 OK"));
await click('.d-mode [data-v="hall"]');
await fill(".d-target", 350);
check("位置が決まると「使用中」になる", await until(async () => (await text(".s-hall")) === "使用中・模擬の値") && Math.abs(+(await text(".s-amp")) - 1) < 0.2, `${await text(".s-hall")} 強さ ${await text(".s-amp")}`);
await click(".d-move"); await isState("位置決め中");
const seen = new Set();
for (let i = 0; i < 12; i++) { if (await state() === "位置決め中") seen.add(await text(".s-bar b")); await sleep(100); }
check("走っている間も、ホールセンサーの値が変わっていく", seen.size >= 3, [...seen].slice(0, 5).join("、"));
check("ホールセンサーの位置で運ぶ", await toast(/着きました/, 9000) && await isState(OFF, 6000) && Math.abs(await X() - 350) <= 5, `${await text(".d-x")} mm`);
// 5b. 自動校正（直線、模擬走行）
if (!(await page.locator(".d-auto").evaluate((e) => e.open))) await click(".d-auto summary");
await click(".d-simhall"); await isState(OFF);                       // 模擬のセンサーを外す。実機と同じように、校正の前から始めるため
await click(".d-simhall"); await sleep(400);
const setting = async (k) => +(await page.inputValue(`.d-param[data-name="${k}"] input`));
check("自動校正：模擬走行では、非常停止の確認はいらない", /模擬走行なので/.test(await text(".d-aready")) && await page.locator(".d-acal").isEnabled(), await text(".d-aready"));
if (!REAL) {
  dialogs.length = 0; await click(".d-acal");
  check("始めると、段階が出る（確認が 1 回出る）", await until(async () => /▶ センサー/.test(await text(".d-steps")), 5000) && dialogs.length === 1 && !(await page.locator(".d-mv").isEnabled()), await text(".d-steps"));
  await sleep(700); await shot("自動校正_途中_1280x800");
  await click(".d-auto .d-stop");
  check("途中で止めると、出力が切れて設定が元に戻る", await until(async () => /中止しました.*元に戻しました/.test(await text(".d-amsg")), 8000) && await isState(OFF) && await until(async () => await setting("HOLD_TIMEOUT") === 2000), `${await text(".d-amsg")} / ${await setting("HOLD_TIMEOUT")}`);
  boards.cart.back(true); await click(".d-acal");
  check("台車が逆へ動いたら、止めて理由を出す", await until(async () => /V と W の線/.test(await text(".d-amsg")), 15000) && await isState(OFF) && /✖ センサー/.test(await text(".d-steps")), await text(".d-amsg"));
  boards.cart.back(false); await click(".d-acal");
  check("使えない記録なら、設定を変えずに止まる", await until(async () => /電気角を求められませんでした/.test(await text(".d-amsg")), 25000) && await until(async () => await setting("HOLD_TIMEOUT") === 2000 && await setting("THETA_OFFSET") === 90), await text(".d-amsg"));
  check("失敗したときは、結果を出さない", !(await page.locator(".d-ares").isVisible()));
} else {
  await click(".d-acal");
  const ended = await until(async () => /秒で終わりました|中止/.test(await text(".d-amsg")), 150000);
  check("自動校正が、ボードの模擬走行で 3 分以内に終わる", ended && /終わりました/.test(await text(".d-amsg")), await text(".d-amsg"));
  await shot("自動校正_結果_1280x800");
  const ke = await setting("KE");
  check("結果の表に、求めた値が出る", /KE/.test(await text(".d-atable")) && ke > 0.2 && ke < 0.27 && /逆起電力 0\.(29|30|31)/.test(await text(".d-ameas")), `${await text(".d-ameas")}`);
  const [file] = await Promise.all([page.waitForEvent("download"), click(".d-afile")]);
  const saved = JSON.parse(await readFile(await file.path(), "utf8"));
  check("記録をファイルに残せる", saved.summary.kind === "autocal" && saved.records.length === 4 && saved.records[1].fast.length > 50000 && saved.log.length > 20, `${file.suggestedFilename()}、${saved.records.map((r) => r.name)}`);
  await click(".d-aundo");
  check("「元に戻す」で、校正の前の設定に戻る", await until(async () => await setting("KE") === 0 && await setting("THETA_OFFSET") === 90), `KE=${await setting("KE")}`);
}
{
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), (async () => { if (!(await page.locator(".d-log").evaluate((e) => e.open))) await click(".d-log summary"); await click(".d-lastrun"); })()]);
  const saved = JSON.parse(await readFile(await file.path(), "utf8"));
  check("直前の運転の記録をファイルに残せる", saved.summary.kind === "fetch" && saved.records[0].fast.startsWith("t,x,aux,v") && saved.records[0].slow.startsWith("t,h1"), file.suggestedFilename());
}
await click(".d-auto summary"); await click(".d-log summary");

await click(".d-simhall"); await sleep(200);
await click(".d-simon"); await until(async () => !(await page.locator(".d-simon").isChecked()) && (await text(".d-radio")) === "位置なし");

// 6. 円に切り替える
await click(".d-set summary");
// 円は、決定 013 の形（5 つのまとまりを全部直列。70 回巻き）で確かめる
for (const [k, v] of Object.entries({ ...(REAL && { KE: 0.6 }), L_TRACK_MM: 3000, N_SEC: 5, TAU_MM: 37.5, L_CART_MM: 187.5, R_COIL: 0.84, L_COIL: 0.58, V_DROP: 0, KP_V: 0.6, KI_V: 1.5, ACC_MAX: 3, COURSE: 0 })) await fill(`.d-param[data-name="${k}"] input`, v);
check("設定で円に切り替える", await until(async () => !(await page.locator(".drive.line").count())) && await page.locator(".d-run").isVisible() && !(await page.locator(".d-place").isVisible()));
check("円のコース図に、コイルが 60 個出る", await until(async () => (await coils()).length === 60) && !(await page.locator(".d-field").isVisible()) && !(await page.locator(".d-look").isVisible()));
await click(".d-set summary");
await click(".d-simon");
check("円でも、模擬走行を始められる", await until(async () => (await text(".d-radio")) === "無線 OK" && await page.locator(".d-sim").isVisible()));
dialogs.length = 0;

// 7. 走る・速さを変える・止める
await fill(".d-speed", 3);
await click(".d-go");
check("走る（確認が 1 回出る）", await isState("走行中") && dialogs.length === 1, tx.slice(-3).join(" / "));
const near = (v) => until(async () => Math.abs(+(await text(".d-v")) - v) <= 0.1, 4000);
check("3.0 km/h になる", await near(3), await text(".d-v"));
const fwd = await turn();
check("前へ走ると、磁界が前へ進む（速いときはゆっくり描く）", fwd > 200 && fwd < 700 && /分の 1 の速さ/.test(await text(".d-power")), `0.4 秒で ${fwd}°、${await text(".d-power")}`);
await click('.d-step[data-d="1"]');
check("走りながら 3.5 km/h に変える", await near(3.5), await text(".d-v"));
check("走っている間は向きを変えられない", await page.locator('.d-dir [data-v="REV"]').isDisabled());
await shot("走行中_1280x800");
await click(".d-run .d-stop");
check("止める", await isState(OFF, 4000));
await click('.d-dir [data-v="REV"]');
await click(".d-go");
const x0 = await until(async () => +(await text(".d-v")) > 1, 4000) && +(await text(".d-x"));
await sleep(400);
const dx = ((+(await text(".d-x")) - x0 + 4500) % 3000) - 1500;
const rev = await turn();
check("後へ走ると、磁界が後へ進む", rev < -100, `0.4 秒で ${rev}°`);
check("後ろ向きに走る（確認は出ない）", dx < -50 && dialogs.length === 1, `0.4 秒で ${dx} mm`);

// 7-2. 台車のいないコイルを、リレーで飛ばしながら走る
await click(".d-run .d-stop"); await isState(OFF, 4000);
const inUse = () => page.locator(".c-sec.on").count();
await click(".d-set summary");
await fill('.d-param[data-name="RELAY"] input', 1);
await click(".d-set summary");
await click('.d-dir [data-v="FWD"]');
await click(".d-go"); await isState("走行中");
check("リレーあり：使っている 2 つ（切り替えの途中は 3 つ）だけが光り、台車はその上にいる", await until(async () => (await inUse()) === 2, 4000) && await page.evaluate(() => {
  const on = [...document.querySelectorAll(".c-sec")].map((e) => e.classList.contains("on")), x = +document.querySelector(".d-x").textContent;
  return on.length === 5 && on[Math.floor(x / 600) % 5] && on[Math.floor(((x - 187.5 + 3000) % 3000) / 600)];
}), `${await inUse()} つ、${await text(".d-x")} mm`);
const lit = (await coils()).filter((k) => +k !== 0).length;
check("　飛ばしているコイルには、磁界を描かない", lit > 0 && lit <= 36, `${lit} 個`);
await shot("リレーあり_1280x800");
await click(".d-run .d-stop"); await isState(OFF, 4000);
await click(".d-set summary");
await fill('.d-param[data-name="RELAY"] input', 0);
await click(".d-set summary");
await click(".d-go"); await isState("走行中"); await sleep(300);
check("リレーなしに戻すと、5 つ全部が光る", await until(async () => (await inUse()) === 5, 2000), `${await inUse()} つ`);

// 8. 画面が隠れたら止まる
const hide = (v) => page.evaluate((s) => { Object.defineProperty(document, "visibilityState", { configurable: true, value: s }); document.dispatchEvent(new Event("visibilitychange")); }, v);
await hide("hidden");
check("画面が隠れると止まる", await isState(OFF, 4000));
await hide("visible");
check("戻ると知らせる", await toast(/隠れたので/));
await click('.d-dir [data-v="FWD"]');

// 画面が固まったら、合図が途切れて地上が止める
const freeze = (ms) => page.evaluate((t) => { for (const e = performance.now() + t; performance.now() < e;); }, ms);
await idle();
await click(".d-go"); await isState("走行中"); await sleep(400);
await freeze(250);
check("画面が 0.25 秒固まっても走り続ける", await isState("走行中", 100) && !(await sleep(400)) && (await state()) === "走行中");
await freeze(1200);
check("画面が 1.2 秒固まると、地上が止めて知らせる", await toast(/合図が途切れた/, 1500) && await isState(OFF, 4000), await text("#toast"));
check("固まりが直っても動き出さず、理由が残る", !(await sleep(500)) && (await state()) === OFF && /合図が途切れた/.test(await text(".d-run .d-hint")), await text(".d-run .d-hint"));
await idle();

// 9. 円の位置決め（コース図をタップして目標を決める）
const box = await page.locator(".d-course").boundingBox(), side = Math.min(box.width, box.height);
const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
await page.mouse.click(cx + side * 0.36, cy);
check("コース図の右端をタップすると 750 mm", Math.abs(+(await page.inputValue(".d-target")) - 750) <= 10, await page.inputValue(".d-target"));
const goal = +(await page.inputValue(".d-target"));
await click(".d-move");
check("運ぶ", await isState("位置決め中"));
await shot("位置決め中_1280x800");
check("着いたら知らせる", await toast(/着きました/, 9000), await text("#toast"));
check("終わったら出力を切る", await isState(OFF, 6000) && Math.abs(+(await text(".d-x")) - goal) <= 5, `${await text(".d-x")} mm`);

// 10. 異常
await click(".d-go"); await isState("走行中"); await sleep(300);
await click(".d-estop");
check("非常停止", await isState("異常で停止", 500) && /画面の非常停止/.test(await text(".d-what")));
check("解除するまで走れない", await page.locator(".d-go").isDisabled());
await click(".d-reset");
check("解除", await isState(OFF));
await until(async () => (await text(".d-v")) === "0.0", 6000);
await click(".d-go"); await isState("走行中"); await sleep(200);
cart("SIM MUTE 400");
check("無線が途切れると止まり、理由が出る", await isState("異常で停止", 1500) && /無線が途切れ/.test(await text(".d-what")), await text(".d-what"));
await shot("異常_1280x800");
await click(".d-reset"); await isState(OFF);
await until(async () => (await text(".d-v")) === "0.0", 6000);

// 11. 試験: 周波数で回す・直流励磁・校正
await fill('.d-fields [data-k="f"]', 10); await fill('.d-fields [data-k="m"]', 0.1);
const RUNF = '.d-test .d-fore[data-for="run"]';
await until(async () => /脱調しそう/.test(await text(RUNF)) && !/計算中/.test(await text(RUNF)), 5000);
check("円では、周波数で回すときの見込みが出る", /^■ 脱調しそう/.test(await text(RUNF)) && !(await page.locator(".d-set .d-fore[data-for=move]").isVisible()), await text(RUNF));
await click(".d-freq");
check("周波数で回す", await isState("周波数で運転中") && await until(async () => /今 10\.0 Hz/.test(await text(".d-info"))), await text(".d-info"));
await click(".d-test .d-stop");
if (REAL) { await sleep(800); check("　模擬の台車は、ついてこない（10 Hz なら 2.7 km/h のはず）", +(await text(".d-v")) < 1.5, `${await text(".d-v")} km/h`); }
check("止める（試験）", await isState(OFF, 4000));
await until(async () => (await text(".d-v")) === "0.0", 6000);
for (const [deg, k] of [[90, 0], [210, 2], [330, 1]]) {
  await fill('.d-fields [data-k="deg"]', deg); await click(".d-dc"); await isState("直流励磁中");
  const good = async () => { const v = (await coils()).slice(0, 3), a = v[k]; return a > 0.1 && v.every((x, i) => i === k || Math.abs(x + a / 2) < 0.02); };
  check(`直流励磁 ${deg}°：${"UVW"[k]} のコイルが N、ほかは半分の強さの S`, await until(good), (await coils()).slice(0, 3).join(" "));
}
await fill('.d-fields [data-k="deg"]', 0); await click(".d-dc");
let cal = false;
for (let i = 0; i < 16 && !cal; i++) { await sleep(500); await click(".d-cal"); cal = await toast(/校正しました/, 200); }   // 台車が止まるまでは断られる
check("直流励磁 → 校正", cal, await text("#toast"));
await click(".d-test .d-stop"); await isState(OFF, 4000);

check("止めると、磁界が消える", await until(async () => (await coils()).every((v) => !v)));
cart("SIM MUTE 2200");
check("台車から届かなくなると、古い値だと知らせる", await until(async () => /秒前の古い値/.test(await text(".s-age"))), await text(".s-age"));
check("届き始めると、戻る", await until(async () => (await text(".s-age")) === "今の値", 5000));

// 12. 設定
await click(".d-set summary");
const vdc = '.d-param[data-name="VDC"] input';
await fill(vdc, 99);
check("範囲の外は断られ、元の値に戻る", await toast(/VDC は 5〜30/) && (await page.inputValue(vdc)) === "24");
await fill(vdc, 23.5);
check("値を変える", await until(async () => await page.locator('.d-param.changed[data-name="VDC"]').count() === 1 && await page.locator(".d-dirty").isVisible()));
await shot("設定_1280x800");
if (!REAL) { await click(".d-save"); check("保存", await toast(/保存しました/) && !(await page.locator(".d-dirty").isVisible())); }
// 無線のチャンネル
const chOf = '.d-param[data-name="CHANNEL"] input';
check("今のチャンネルが出る", await until(async () => /^チャンネル (1|6|11)（自動）$/.test(await text(".d-ch"))), await text(".d-ch"));
await click(".d-find");
check("すいているチャンネルを選び直せる", await toast(/^チャンネル (1|6|11) を選びました/, 3000) && /1 は \S+ ms、6 は \S+ ms、11 は \S+ ms/.test(await text(".d-chnote")), await text(".d-chnote"));
await shot("wifi");
await fill(chOf, 3);
check("使わないチャンネルは断って、元の値に戻す", await toast(/0・1・6・11 のどれか/) && await until(async () => (await page.inputValue(chOf)) === "0"));
await fill(chOf, 11);
check("決めたチャンネルに移る", await until(async () => (await text(".d-ch")) === "チャンネル 11（設定の CHANNEL で決めている）") && await until(async () => /^(無線 OK|位置なし)$/.test(await text(".d-radio"))), await text(".d-radio"));
await fill(chOf, 0);
check("自動に戻すと、選び直す", await until(async () => /^チャンネル (1|6|11)（自動）$/.test(await text(".d-ch")), 3000) && await until(async () => /^(無線 OK|位置なし)$/.test(await text(".d-radio")), 3000), await text(".d-ch"));
await click(".d-def");
check("既定に戻す（直線に戻る）", await until(async () => (await page.inputValue(vdc)) === "24" && (await page.locator(".drive.line").count()) === 1));
await click(".d-log summary");
check("通信ログが見える", await page.locator(".d-log #log").isVisible() && !/alive/.test(await text("#log")));
for (const s of [".d-set", ".d-log", ".d-test"]) await click(`${s} summary`);

// 13. 画面の大きさ（直線）
for (const [w, h, n] of [[412, 915, "Pixel縦"], [915, 412, "Pixel横"], [800, 1280, "タブレット縦"], [1280, 800, "タブレット横"], [1920, 1080, "PC"]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.evaluate(() => scrollTo(0, 0));
  await sleep(120);
  await shot(`${n}_${w}x${h}`);
  await page.evaluate(() => { document.querySelectorAll(".drive details").forEach((d) => (d.open = true)); scrollTo(0, 1e6); });
  await sleep(120);
  await shot(`${n}_${w}x${h}_下`);
  const r = await page.evaluate(() => {
    const e = document.querySelector(".d-estop").getBoundingClientRect(), W = document.documentElement.clientWidth;
    const hit = document.elementFromPoint(e.x + e.width / 2, e.y + e.height / 2)?.className;
    const small = [...document.querySelectorAll(".drive button, .drive input[type=number]")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).length;
    return { over: document.documentElement.scrollWidth - W, seen: e.top >= 0 && e.bottom <= innerHeight && e.right <= W && hit === "d-estop", small,
             out: [...document.querySelectorAll(".drive *")].filter((x) => x.offsetParent && x.getBoundingClientRect().right > W + 1).map((x) => x.className).slice(0, 3) };
  });
  check(`${n} ${w}×${h}: 横にはみ出さず、下まで送っても非常停止が見える`, r.over <= 0 && r.seen && !r.small && !r.out.length, JSON.stringify(r));
  await page.evaluate(() => document.querySelectorAll(".drive details").forEach((d) => (d.open = false)));
}

// 14. 切断・つなぎ間違い
await page.evaluate(() => window.__open.ground.error(new Error("lost")));
check("USB が切れたら元の画面に戻って知らせる", await toast(/USB が切れました/) && await page.locator(".inst").isVisible() && !(await page.locator(".drive").isVisible()));
if (!REAL) {   // 合図を知らない、古い地上のプログラム
  boards.ground.old(true);
  await connect("ground");
  check("地上のプログラムが古いと知らせる", await toast(/プログラムが古い/) && await isState(OFF));
  if (!(await page.locator(".d-sens").evaluate((e) => e.open))) await click(".d-sens summary");
  const n = sensTx; await sleep(700);
  check("古いプログラムには、センサーの値を聞かない", sensTx === n && /古いため/.test(await text(".s-age")));
  boards.ground.old(false);
  await page.evaluate(() => window.__open.ground.error(new Error("lost")));
  await until(() => page.locator(".inst").isVisible());
}
await connect("bridge");
check("通信用のボードにつなぐと知らせる", await until(async () => /通信用のボード/.test(await text(".d-what"))) && await page.locator(".d-go").isDisabled());
await click("#connect");
}
if (!PART || PART === "view") {   // 15. 最初の 1 画面と、小さいグラフ
  await until(() => page.locator(".inst").isVisible());
  await page.setViewportSize({ width: 1280, height: 800 });
  await connect("ground"); await isState(OFF);
  await until(async () => (await page.locator(".d-param").count()) === nParam);
  const now = (name) => text(`.t-now b[data-v="${name}"]`), win = (i) => `.t-win[data-i="${i}"]`;
  // 窓の中の色の数：黄（1 本目の線）・青（2 本目）・緑（出力 ON の塗り。end は右端の位置 [%]）・明るい緑（開始の印）
  const px = (i) => page.evaluate((n) => {
    const c = document.querySelector(`.t-win[data-i="${n}"] canvas`), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, r = { yellow: 0, blue: 0, on: 0, go: 0, end: 0 };
    for (let k = 0; k < d.length; k += 4) { const [R, G, B] = [d[k], d[k + 1], d[k + 2]]; if (R > 130 && G > 100 && B < 60) r.yellow++; else if (B > 160 && R < 100) r.blue++; else if (G > 120 && R < 90 && B < 110) r.go++; else if (G > R + 12 && G > B + 8 && G < 60) { r.on++; r.end = Math.max(r.end, Math.round((k / 4) % c.width / c.width * 100)); } }
    return r;
  }, i);
  check("グラフの札に、今の値が出る", await until(async () => +(await now("us")) > 0 && +(await now("rssi")) < 0 && +(await now("cchip")) > 0 && +(await now("bchip")) > 0), `計算 ${await now("us")}・最大 ${await now("usmax")} µs、電波 ${await now("rssi")} dBm、間隔 ${await now("gap")} ms、温度 台車 ${await now("cchip")}・地上 ${await now("chip")}・通信用 ${await now("bchip")} ℃`);
  if (!REAL) check("地上の値と合う", [await now("us"), await now("usmax"), await now("rssi"), await now("gap"), await now("cchip"), await now("chip"), await now("bchip")].join() === "31,74,-52,3.2,45.1,41.5,47.8");
  else check("電波の強さが、ありえる範囲", +(await now("rssi")) < -5 && +(await now("rssi")) > -95 && (await Promise.all(["cchip", "chip", "bchip"].map(now))).every((t) => +t > 15 && +t < 105));
  check("「センサーと状態」にも、3 個の温度が出る", await until(async () => (await Promise.all([".s-tcart", ".s-tground", ".s-tbridge"].map(text))).every((t) => +t > 15 && +t < 105)), (await Promise.all([".s-tcart", ".s-tground", ".s-tbridge"].map(text))).join("・"));
  check("上の帯にも、電波の強さが出る", /^-\d+ dBm$/.test(await text(".d-dbm")), await text(".d-dbm"));
  check("Bluetooth の線は、USB のときは「–」", (await now("bt")) === "–");
  await page.locator(".t-div").selectOption("1"); await sleep(1500);
  const p0 = await px(2);
  check("線を描く。出力が OFF の間は塗らない", p0.yellow > 40 && p0.blue > 40 && !p0.on, JSON.stringify(p0));

  // 母線の電流・電圧・電力（INA226）と、シャントの選択
  const par = (n) => `.d-param[data-name="${n}"]`, sent = (re) => until(async () => tx.some((l) => re.test(l)));
  if (REAL) check("INA226 がなくても、ほかは動く", await until(async () => /^(INA226 なし|測定中)$/.test(await text(".s-ina"))), await text(".s-ina"));
  else {
    check("母線の電流・電圧・電力が出る", await until(async () => (await text(".s-ina")) === "測定中") && [await text(".s-ibus"), await text(".s-vbus"), await text(".s-pbus")].join() === "1.00,24.60,24.6", [await text(".s-ibus"), await text(".s-vbus"), await text(".s-pbus")].join());
    await page.locator(`${win(4)} .t-kind`).selectOption("bp");
    check("電力をグラフに出せる", await until(async () => (await now("pbus")) === "24.6"));
    await page.locator(`${win(4)} .t-kind`).selectOption("gap");
    await click(".d-set summary");
    check("シャントは、よくある大きさから選ぶ", (await page.locator(`${par("SHUNT_A")} option`).allTextContents()).join().includes("20 A / 75 mV,30 A / 75 mV") && await page.inputValue(`${par("SHUNT_A")} select`) === "50" && /±63 A/.test(await text(".d-range")), await text(".d-range"));
    tx.length = 0;
    await page.locator(`${par("SHUNT_A")} select`).selectOption("20");
    check("選ぶと、ボードに送って、電流の値と範囲が変わる", await sent(/^INV SET SHUNT_A 20$/) && await until(async () => (await text(".s-ibus")) === "0.48") && /±30 A/.test(await text(".d-range")), `${await text(".s-ibus")} A、${await text(".d-range")}`);
    await page.locator(`${par("SHUNT_A")} select`).selectOption("50"); await until(async () => (await text(".s-ibus")) === "1.00"); await sleep(2300);
    await page.locator(".d-shunt").scrollIntoViewIfNeeded(); await shot("設定_シャント_1280x800");
    tx.length = 0;
    await fill(".d-ireal", 1.2); await click(".d-ical");
    check("実際の電流を入れると、係数を合わせる", await sent(/^INV SET I_BUS_CAL 1\.2000$/) && await until(async () => (await text(".s-ibus")) === "1.20"), tx.join());
    tx.length = 0; await sleep(2300);
    await fill(".d-ireal", 9); await click(".d-ical");
    check("かけ離れた値では、合わせない", await toast(/違いすぎます/) && !tx.some((l) => /I_BUS_CAL/.test(l)));
    await fill(`${par("VDC")} input`, 20);
    check("VDC が実際と違うと知らせる", await until(async () => /設定の VDC（20 V）と違う/.test(await text(".s-inanote"))));
    boards.ground.noIna(true);
    check("INA226 がなければ、値を出さない", await until(async () => (await text(".s-ina")) === "INA226 なし") && (await text(".s-vbus")) === "–");
    boards.ground.noIna(false);
    await click(".d-def"); await until(async () => (await page.inputValue(`${par("VDC")} input`)) === "24");
    await click(".d-set summary");
  }

  // 動かすと、塗りと印が付く
  await click(".d-test summary");
  await page.locator(".d-simon").check(); await until(async () => await page.locator(".d-sim").isVisible()); await sleep(300);
  await click(".d-test summary");
  await page.evaluate(() => scrollTo(0, 0));
  await fill(".d-here", 330); await click(".d-set-here"); await click('.d-mode [data-v="open"]'); await fill('[data-k="mM"]', 0.3);
  await until(async () => !/まだ位置を合わせていません/.test(await text(".d-est")));
  check("「センサーなし」では、ホールセンサーの校正を求めない", !/ホールセンサー/.test(await text(".d-est")), await text(".d-est"));
  await move(450, 0, 0.5); await isState("センサーなしで移動中"); await sleep(700);
  const p1 = await px(1);
  check("出力が入っている間を塗り、開始の印を付ける", p1.on > 100 && p1.go > 10 && +(await now("amps")) > 0, `${JSON.stringify(p1)} 電流 ${await now("amps")} A、目標 ${await now("vref")} km/h`);
  await shot("グラフ_移動中_1280x800");
  await toast(/目標まで動かしました/, 8000); await isState(OFF, 4000); await sleep(300);
  const p2 = await px(1); await sleep(600); const p3 = await px(1);
  check("止まると、塗りが止まる", p1.end >= 98 && p2.end < 98 && p3.end <= p2.end - 4, `右端 ${p1.end} → ${p2.end} → ${p3.end} %`);

  // 固定・横の目盛り・種類・拡大・指した時刻の値
  await page.locator(".t-div").selectOption("5");
  const pic = () => page.evaluate(() => document.querySelector(".t-win canvas").toDataURL().length + document.querySelector(".t-win canvas").toDataURL().slice(-400));
  await click(".t-hold");
  const a = await pic(); await sleep(700);
  check("表示を固定すると、グラフが動かない", a === await pic() && /固定中/.test(await text(".t-at")) && await isState(OFF));
  await click(".t-hold"); await sleep(700);
  check("解除すると、また動く", a !== await pic() && (await text(".t-at")) === "");
  await page.locator(".t-div").selectOption("1");
  await page.locator(`${win(5)} .t-kind`).selectOption("hall");
  check("窓の種類と横の目盛りを替えられ、覚えている", await until(async () => +(await now("h1")) > 0) && await page.evaluate(() => { const s = JSON.parse(localStorage.getItem("fgen-drive-v1")); return s.trend[5] === "hall" && s.tdiv === 1; }));
  await page.locator(`${win(5)} .t-kind`).selectOption("imut");
  check("IMU の温度も選べる", await until(async () => +(await now("temp")) > 0), await now("temp"));
  await page.locator(`${win(5)} .t-kind`).selectOption("temp"); await page.locator(".t-div").selectOption("5");
  await click(`${win(3)} canvas`); await sleep(200);
  check("窓を押すと大きくなる", await page.locator(win(3)).isVisible() && !(await page.locator(win(0)).isVisible()));
  await page.mouse.move(5, 5);
  const box = await page.locator(`${win(3)} canvas`).boundingBox();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2);
  check("指した時刻の値が出る", await until(async () => (await text(".t-at")) === "5.0 秒前の値") && +(await now("rssi")) < 0, `${await text(".t-at")} ${await now("rssi")} dBm`);
  await shot("グラフ_拡大_1280x800");
  await click(`${win(3)} canvas`); await page.mouse.move(5, 5); await sleep(200);
  check("もう一度押すと戻る", await page.locator(win(0)).isVisible() && (await text(".t-at")) === "");

  // 途切れ
  cart("SIM MUTE 2500");
  check("台車から届かない間は、値を出さない", await until(async () => (await now("v")) === "–" && (await now("rssi")) === "–", 5000), `間隔 ${await now("gap")} ms`);
  check("届き始めると、戻る", await until(async () => +(await now("rssi")) < 0, 6000));

  // 最初の 1 画面に、動かす・止める・非常停止が収まるか
  const fit = () => page.evaluate(() => {
    // せまい画面の「センサーあり」と円では、「位置決め」のカードは下へ送ってよい
    const seen = [".d-estop", ".d-mv", ".d-go", ".d-move", ".d-ops .d-stop", ".d-ops input", ".d-set-here"].flatMap((s) => [...document.querySelectorAll(s)]).filter((e) => e.offsetParent && !(innerWidth < 760 && e.closest(".d-goto")));
    const bad = seen.filter((e) => { const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.bottom > innerHeight || r.top < 0 || r.right > innerWidth || !(h === e || e.contains(h)); });
    const ops = document.querySelector(".d-ops").getBoundingClientRect(), g = document.querySelector(".d-trend").getBoundingClientRect(), k = [...document.querySelectorAll(".t-win")].map((e) => e.getBoundingClientRect().height);
    return { n: seen.length, bad: bad.map((e) => e.className || e.dataset.k), 操作の下端: Math.round(ops.bottom), グラフ: [Math.round(g.top), Math.round(g.bottom)], 窓: Math.round(Math.min(...k)), h: innerHeight, over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  const sizes = [[1280, 800, "タブレット横"], [1280, 720, "PC小"], [1884, 890, "PC窓"], [1920, 1080, "PC"], [800, 1280, "タブレット縦"], [412, 800, "Pixel縦"]];
  const look = async (mode) => {
    for (const [w, h, n] of sizes) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => scrollTo(0, 0));
      await sleep(250);
      await shot(`${mode}_${n}_${w}x${h}`);
      const r = await fit(), wide = w >= 1000;
      check(`${mode} ${n} ${w}×${h}: 送らずに「動かす」「止める」「非常停止」を押せる`, !r.bad.length && r.over <= 0 && (!wide || r.グラフ[1] <= h), JSON.stringify(r));
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  await look("センサーなし");
  await click('.d-mode [data-v="hall"]'); await sleep(200);
  await look("センサーあり");
  await click('.d-mode [data-v="open"]');
  await click(".d-set summary"); await fill('.d-param[data-name="COURSE"] input', 0);
  await until(async () => !(await page.locator(".drive.line").count()));
  await click(".d-set summary");
  await look("円");
  await click(".d-set summary"); await click(".d-def"); await until(async () => (await page.locator(".drive.line").count()) === 1); await click(".d-set summary");
  await click("#connect"); await until(() => page.locator(".inst").isVisible());
  if (!REAL) {
    boards.ground.old(true); await connect("ground"); await isState(OFF);
    check("古い地上のプログラムでは、足りない窓だけ知らせる", await until(async () => (await page.locator(".t-win canvas").evaluateAll((e) => e.map((x) => x.dataset.note))).filter((t) => /書き込みが必要/.test(t)).length === 2 && /書き込みが必要/.test(await text(".s-inanote"))) && await isState(OFF));
    boards.ground.old(false); await click("#connect");
  }
}
if (!REAL && (!PART || PART === "bt")) {   // 16. Bluetooth（通信用のボードを通す）
  await until(() => page.locator(".inst").isVisible());
  const bt = (f) => page.evaluate(f);
  answers.push("111111", "246810"); dialogs.length = 0;
  await click("#bt");
  check("暗証番号を間違えると聞き直し、合えば走行の画面になる", await isState(OFF) && dialogs.length === 2 && /違います/.test(dialogs[1]), dialogs.length);
  check("設定の一覧も届く", await until(async () => (await page.locator(".d-param").count()) === nParam));
  await bt(() => window.__bt.push("EVT BRIDGE RSSI -61\n"));
  check("Bluetooth の電波の強さも、グラフに出る", await until(async () => (await text('.t-now b[data-v="bt"]')) === "-61") && !/RSSI/.test(await text("#log")));
  await page.setViewportSize({ width: 412, height: 915 });
  await shot("Bluetooth_Pixel縦_412x915");
  await page.setViewportSize({ width: 1280, height: 800 });
  await fill(".d-here", 320); await click(".d-set-here");
  await click('.d-mode [data-v="open"]');
  await move(500, 3, 0.5);
  check("Bluetooth で動かせる", await isState("センサーなしで移動中"));
  await bt(() => { window.__bt.stall = true; });
  await sleep(900);
  boards.ground.write("INV STATUS\n");
  await bt(() => { window.__bt.stall = false; });
  check("電波がつかえて合図が途切れると、地上が止める", await toast(/合図が途切れた/, 2000) && await isState(OFF));
  await move(500, 3, 0.5); await isState("センサーなしで移動中");
  await bt(() => window.__bt.drop());
  check("Bluetooth が切れると、元の画面に戻って知らせる", await toast(/Bluetooth が切れました/) && await page.locator(".inst").isVisible());
  dialogs.length = 0;
  await click("#bt");
  check("つなぎ直すときは暗証番号を聞かず、動き出してもいない", await isState(OFF) && !dialogs.length);
  await bt(() => { window.__bt.push("EVT BRIDGE GROUND 0\n"); });
  check("地上との線が切れると知らせる", await until(async () => /つながっていません/.test(await text(".d-what"))), await text(".d-what"));
  await bt(() => { window.__bt.push("EVT BRIDGE GROUND 1\n"); });
  check("線が戻ると消える", await until(async () => !(await page.locator(".d-alert").isVisible())));
  await click("#connect");
  check("切断すると、終わりの合図を送る", await until(async () => (await bt(() => window.__bt.log.join())) === "BYE"));
}
check("アプリのエラーがない", !errors.length, errors.join(" | "));

await browser.close();
// 変えたパラメータは保存していないので、再起動で戻る。再起動の間に命令を送らないように、先に画面を閉じる
if (REAL) { cart("SIM 0"); boards.ground.write("\nINV DISABLE\nreboot\n"); await sleep(300); }
srv.close();
await Promise.race([Promise.all(Object.values(boards).map((b) => b.close())), sleep(2000)]);
console.log(ng ? `不合格 ${ng} 件` : "全部合格");
process.exit(ng ? 1 : 0);
