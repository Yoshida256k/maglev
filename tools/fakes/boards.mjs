// check_drive.mjs が使う、偽の地上・台車のボード：{ write(文字), onData(文字), close() }（本物は board.mjs）
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../board.mjs";

// firmware/s3 の地上・台車のまね。状態の移り変わりと返事の形だけで、制御の中身は簡単なもの
export async function fakeBoards() {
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
