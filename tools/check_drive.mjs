// 操作アプリの「走行の画面」（S3 用、app/web/js/drive.js）を、ブラウザで実際に操作して確かめる。約 40 秒
//
//   node tools/check_drive.mjs                    偽のボードで確かめる（機材はいらない）
//   node tools/check_drive.mjs --real             USB につないだ本物の S3 で確かめる（地上と台車。台車は模擬走行）
//   --shots <フォルダ>                            画面の画像を残す
//
// --real は firmware/s3/ports.local.ini の MAC からポートを探す。モニターは閉じ、インバーターは外しておくこと。
// 必要なもの: Node.js、playwright（--real では PlatformIO も）
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL = process.argv.includes("--real");
const SHOTS = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ng = 0;
const check = (name, ok, more = "") => { if (!ok) ng++; console.log(`${ok ? "OK" : "NG"}  ${name}${more !== "" ? `  (${more})` : ""}`); };

// ---------------- ボード（本物・偽物とも { write(text), onData, close() }） ----------------
function realBoard(role) {
  const py = path.join(os.homedir(), ".platformio/penv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const code = `
import sys, threading, configparser
sys.path.insert(0, "scripts")
from serial import Serial
from serial_check import INI, find_port
cp = configparser.ConfigParser(inline_comment_prefixes=(";",)); cp.read(INI, encoding="utf-8")
s = Serial(); s.port = find_port(cp["env:${role}"]["custom_mac"]); s.baudrate = 115200; s.timeout = 0.02; s.dtr = s.rts = False; s.open()
def out():
    while True:
        b = s.read(s.in_waiting or 1)
        if b: sys.stdout.buffer.write(b); sys.stdout.buffer.flush()
threading.Thread(target=out, daemon=True).start()
while True:
    b = sys.stdin.buffer.readline()
    if not b: break
    s.write(b)
`;
  const p = spawn(py, ["-u", "-c", code], { cwd: path.join(ROOT, "firmware/s3"), stdio: ["pipe", "pipe", "inherit"] });
  const b = { onData: () => {}, write: (t) => p.stdin.write(t), close: () => new Promise((r) => { p.on("close", r); p.stdin.end(); }) };
  p.stdout.setEncoding("utf8").on("data", (t) => b.onData(t));
  return b;
}

// firmware/s3 の地上・台車のまね。状態の移り変わりと返事の形だけで、制御の中身は簡単なもの
async function fakeBoards() {
  const src = await readFile(path.join(ROOT, "firmware/s3/src/ground/params.h"), "utf8");
  const defs = [...src.matchAll(/^\s+X\((\w+),\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*"([^"]*)"\)/gm)]
    .map((m) => [m[1], ...m.slice(2, 5).map((v) => (v.trim() === "M_CEIL" ? 0.3 : +v)), m[5]]);
  const prm = Object.fromEntries(defs.map((d) => [d[0], d[1]]));
  const c = { on: false, x: 0, v: 0, mute: 0 };
  const g = { st: "OFF", fault: "NONE", dir: "FWD", f: 0, m: 0, ft: 0, mt: 0, deg: 0, vt: 0, xt: 0, sim: 0, after: "OFF", t: 0, arrived: 0 };
  const dev = {};
  const make = (role, cmd) => {
    let buf = "";
    dev[role] = { onData: () => {}, async close() {}, say: (s) => dev[role].onData(s + "\r\n"),
      write(t) { buf += t; for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); cmd(l) || dev[role].say(l === "ID" ? `OK ID MAGLEV-${role}` : `echo: ${l}`); } } };
  };
  const say = (s) => dev.ground.say(s), age = () => (Date.now() < c.mute ? 300 : 1.2);
  const status = () => say(`OK INV state=${g.st} f=${g.f.toFixed(3)} ftgt=${g.ft} m=${g.m.toFixed(4)} mtgt=${g.mt} mlim=0.1000 theta=${g.deg.toFixed(1)} dir=${g.dir} ` +
    `sd=${["OFF", "FAULT"].includes(g.st) ? 0 : 1} estop=0 fault=${g.fault} pos=${+c.on} x=${(((c.x % 3000) + 3000) % 3000).toFixed(2)} lap=${Math.floor(c.x / 3000)} ` +
    `v=${c.v.toFixed(3)} vref=0 xtgt=${g.xt} age_ms=${age()} sim=${g.sim} relay=000 relay_late=0`);
  const off = (st) => { g.st = st; g.f = g.m = g.ft = g.mt = 0; g.arrived = 0; };
  const trip = (why) => { off("FAULT"); g.fault = why; say(`EVT INV FAULT ${why}`); status(); };
  const err = (s) => (say(`ERR INV ${s}`), true);
  const line = (n) => { const d = defs.find((x) => x[0] === n); return `PRM ${n}=${prm[n]} def=${d[1]} min=${d[2]} max=${d[3]} unit=${d[4]}`; };
  make("ground", (l) => {
    const a = l.trim().split(/\s+/);
    if (a[0] !== "INV") return false;
    const live = !["OFF", "FAULT"].includes(g.st), sync = ["SYNC", "GOTO", "STOPPING"].includes(g.st);
    switch (a[1]) {
      case "GET": if (a[2]) say(line(a[2])); else defs.forEach((d) => say(line(d[0]))); say("OK INV GET"); return true;
      case "SET": {
        const d = defs.find((x) => x[0] === a[2]);
        if (live && g.st !== "IDLE") return err("stop first");
        if (!(+a[3] >= d[2] && +a[3] <= d[3])) return err(`${a[2]} out of range ${d[2]}-${d[3]}`);
        prm[a[2]] = +a[3]; say(line(a[2])); say(`OK INV SET ${a[2]}`); return true;
      }
      case "DEFAULTS": defs.forEach((d) => (prm[d[0]] = d[1])); say("OK INV DEFAULTS"); return true;
      case "SAVE": say("OK INV SAVE"); return true;
      case "SIM": g.sim = +a[2]; break;
      case "DIR": if (live && g.st !== "IDLE") return err("stop first"); g.dir = a[2]; break;
      case "ENABLE": if (g.st === "FAULT") return err("fault (INV RESET first)"); if (g.st === "OFF") { g.st = "PRECHARGE"; g.t = Date.now(); g.fault = "NONE"; } break;
      case "RESET": if (g.st === "FAULT") { g.st = "OFF"; g.fault = "NONE"; } break;
      case "ESTOP": trip("CMD"); return true;
      case "DISABLE": case "STOP":
        if (sync) { g.st = "STOPPING"; g.vt = 0; } else if (["RUN", "DC"].includes(g.st)) { g.st = "RAMPDOWN"; g.mt = 0; } else if (g.st !== "FAULT") off("OFF");
        break;
      case "RUN": g.st = "RUN"; g.ft = +a[2]; g.mt = +a[3]; break;
      case "DC": g.st = "DC"; g.deg = +a[2]; g.mt = +a[3]; break;
      case "CAL": prm.THETA_OFFSET = 87.5; say("OK INV CAL THETA_OFFSET=87.50"); return true;
      case "SPEED": case "GOTO":
        if (g.st !== "IDLE" && !sync) return err("not ready (enable / stop first)");
        if (+c.on !== g.sim) return err("cart not ready (SIM)");
        if (a[1] === "SPEED") { g.st = "SYNC"; g.vt = +a[2] / 3.6 * (g.dir === "REV" ? -1 : 1); } else {
          const d = +a[2] - (((c.x % 3000) + 3000) % 3000);
          g.st = "GOTO"; g.arrived = 0; g.xt = c.x + d - 3000 * Math.round(d / 3000);
        }
        break;
    }
    status();
    return true;
  });
  make("cart", (l) => {
    const a = l.trim().split(/\s+/);
    if (a[0] !== "SIM") return false;
    if (a[1] === "1") Object.assign(c, { on: true, x: 0, v: 0 });
    if (a[1] === "0") c.on = false;
    if (a[1] === "MUTE") c.mute = Date.now() + +a[2];
    dev.cart.say(`OK SIM on=${+c.on}`);
    return true;
  });
  make("bridge", () => false);
  let t0 = Date.now();
  setInterval(() => {
    const now = Date.now(), dt = (now - t0) / 1000; t0 = now;
    const to = (v, w, r) => (v < w ? Math.min(w, v + r * dt) : Math.max(w, v - r * dt));
    if (g.st === "PRECHARGE" && now - g.t > 10) g.st = "IDLE";
    if (g.st === "RUN") g.f = to(g.f, g.ft, 50);
    if (["RUN", "DC", "RAMPDOWN"].includes(g.st)) g.m = to(g.m, Math.min(g.mt, 0.1), 2);
    if (g.st === "RAMPDOWN" && !g.m) { off("OFF"); status(); }
    if (["SYNC", "GOTO", "STOPPING"].includes(g.st) && age() > 20) trip("RADIO");
    if (g.st === "GOTO") {
      const e = (g.xt - c.x) / 1000;
      g.vt = Math.sign(e) * Math.min(1, Math.abs(e) * 5);
      if (!g.arrived && Math.abs(e) < 0.002) { g.arrived = now; say(`EVT INV ARRIVED err_mm=${(e * 1000).toFixed(2)}`); }
      if (g.arrived && now - g.arrived > 1000) { off("OFF"); say("EVT INV HOLD END"); status(); }
    }
    c.v = to(c.v, ["SYNC", "GOTO", "STOPPING"].includes(g.st) ? g.vt : 0, g.st === "GOTO" ? 20 : 3);
    c.x += c.v * dt * 1000;
    if (g.st === "STOPPING" && !c.v) { off("OFF"); status(); }
  }, 5).unref();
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
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
await page.exposeFunction("__write", (role, text) => { if (role === "ground") tx.push(...text.split("\n").filter((l) => l && l !== "INV STATUS")); boards[role].write(text); });
let cartLine = "";
for (const [role, b] of Object.entries(boards)) b.onData = (t) => { if (role === "cart") cartLine = t; page.evaluate(([r, x]) => window.__push?.(r, x), [role, t]).catch(() => {}); };
await page.addInitScript(fakeSerial);
await page.goto(`http://localhost:${srv.address().port}/`);

const text = (s) => page.locator(s).first().textContent();
const state = () => text(".d-state");
const until = async (f, ms = 3000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(20)) if (await f()) return true; return false; };
const isState = (s, ms) => until(async () => (await state()) === s, ms);
const toast = (re, ms) => until(async () => re.test(await text("#toast")), ms);
const click = (s) => page.locator(s).first().click();
const fill = async (s, v) => { await page.locator(s).fill(String(v)); await page.locator(s).blur(); };
const cart = (s) => boards.cart.write(s + "\n");
const connect = (role) => page.evaluate((r) => { window.__pick = r; document.querySelector("#connect").click(); }, role);
const OFF = "停止（出力なし）";
const shot = async (name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

if (REAL) { await sleep(1200); cart("SIM 0"); boards.ground.write("\nINV RESET\nINV DISABLE\nINV SIM 0\n"); await sleep(200); }

// 1. 接続
await connect("ground");
check("つなぐと走行の画面になる", await isState(OFF) && !(await page.locator(".inst").isVisible()));
check("信号線: RTS を先に、別々に下げる（S3 をリセットしない）", (await page.evaluate(() => window.__signals.join())) === '{"requestToSend":false},{"dataTerminalReady":false}');
await until(async () => (await page.locator(".d-param").count()) > 0);
const nParam = [...(await readFile(path.join(ROOT, "firmware/s3/src/ground/params.h"), "utf8")).matchAll(/^\s+X\(\w+,/gm)].length;
check("設定に全部のパラメータが出る", (await page.locator(".d-param").count()) === nParam, `${await page.locator(".d-param").count()} / ${nParam}`);
check("説明のないパラメータがない", !(await text(".d-params")).includes("その他"));

// 2. 台車の位置がないときは、出力を入れない
tx.length = 0;
await click(".d-go");
check("位置がないと走らせない", await toast(/位置を測れていません|無線が届いて/) && !tx.length, tx.join());

// 3. 模擬走行
await click(".d-test summary");
await click(".d-simon");
await page.evaluate(() => { window.__pick = "bridge"; });
await click(".d-cart1");
check("台車でないボードを選ぶと知らせる", await toast(/台車のボードではない/));
await page.evaluate(() => { window.__pick = "cart"; });
await click(".d-cart1");
check("台車の模擬走行を始める", await toast(/模擬走行を始めました/) && await until(async () => (await text(".d-radio")) === "無線 OK"));

// 4. 走る・速さを変える・止める
await fill(".d-speed", 3);
await click(".d-go");
check("走る（確認が 1 回出る）", await isState("走行中") && dialogs.length === 1, tx.slice(-3).join(" / "));
const near = (v) => until(async () => Math.abs(+(await text(".d-v")) - v) <= 0.1, 4000);
check("3.0 km/h になる", await near(3), await text(".d-v"));
await click('.d-step[data-d="1"]');
check("走りながら 3.5 km/h に変える", await near(3.5), await text(".d-v"));
check("走っている間は向きを変えられない", await page.locator('.d-dir [data-v="REV"]').isDisabled());
await shot("走行中_1280x800");
await click(".d-stop");
check("止める", await isState(OFF, 4000));
await click('.d-dir [data-v="REV"]');
await click(".d-go");
const x0 = await until(async () => +(await text(".d-v")) > 1, 4000) && +(await text(".d-x"));
await sleep(400);
const dx = ((+(await text(".d-x")) - x0 + 4500) % 3000) - 1500;
check("後ろ向きに走る（確認は出ない）", dx < -50 && dialogs.length === 1, `0.4 秒で ${dx} mm`);

// 5. 画面が隠れたら止まる
const hide = (v) => page.evaluate((s) => { Object.defineProperty(document, "visibilityState", { configurable: true, value: s }); document.dispatchEvent(new Event("visibilitychange")); }, v);
await hide("hidden");
check("画面が隠れると止まる", await isState(OFF, 4000));
await hide("visible");
check("戻ると知らせる", await toast(/隠れたので/));
await click('.d-dir [data-v="FWD"]');

// 6. 位置決め（コース図をタップして目標を決める）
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

// 7. 異常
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

// 8. 試験: 周波数で回す・直流励磁・校正
await fill('.d-fields [data-k="f"]', 10); await fill('.d-fields [data-k="m"]', 0.1);
await click(".d-freq");
check("周波数で回す", await isState("周波数で運転中") && await until(async () => /今 10\.0 Hz/.test(await text(".d-info"))), await text(".d-info"));
await click(".d-test .d-stop");
check("止める（試験）", await isState(OFF, 4000));
await until(async () => (await text(".d-v")) === "0.0", 6000);
await click(".d-dc"); await isState("直流励磁中");
let cal = false;
for (let i = 0; i < 16 && !cal; i++) { await sleep(500); await click(".d-cal"); cal = await toast(/校正しました/, 200); }   // 台車が止まるまでは断られる
check("直流励磁 → 校正", cal, await text("#toast"));
await click(".d-test .d-stop"); await isState(OFF, 4000);

// 9. 設定
await click(".d-set summary");
const vdc = '.d-param[data-name="VDC"] input';
await fill(vdc, 99);
check("範囲の外は断られ、元の値に戻る", await toast(/VDC は 5〜30/) && (await page.inputValue(vdc)) === "24");
await fill(vdc, 23.5);
check("値を変える", await until(async () => await page.locator('.d-param.changed[data-name="VDC"]').count() === 1 && await page.locator(".d-dirty").isVisible()));
await shot("設定_1280x800");
if (!REAL) { await click(".d-save"); check("保存", await toast(/保存しました/) && !(await page.locator(".d-dirty").isVisible())); }
await click(".d-def");
check("既定に戻す", await until(async () => (await page.inputValue(vdc)) === "24"));
await click(".d-log summary");
check("通信ログが見える", await page.locator(".d-log #log").isVisible() && !/alive/.test(await text("#log")));
for (const s of [".d-set", ".d-log", ".d-test"]) await click(`${s} summary`);

// 10. 画面の大きさ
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

// 11. 切断・つなぎ間違い
await page.evaluate(() => window.__open.ground.error(new Error("lost")));
check("USB が切れたら元の画面に戻って知らせる", await toast(/USB が切れました/) && await page.locator(".inst").isVisible() && !(await page.locator(".drive").isVisible()));
await connect("bridge");
check("通信用のボードにつなぐと知らせる", await until(async () => /通信用のボード/.test(await text(".d-what"))) && await page.locator(".d-go").isDisabled());
check("アプリのエラーがない", !errors.length, errors.join(" | "));

if (REAL) { cart("SIM 0"); boards.ground.write("\nINV DISABLE\nreboot\n"); await sleep(300); }   // 変えたパラメータは保存していないので、再起動で戻る
await browser.close();
srv.close();
await Promise.race([Promise.all(Object.values(boards).map((b) => b.close())), sleep(2000)]);
console.log(ng ? `不合格 ${ng} 件` : "全部合格");
process.exit(ng ? 1 : 0);
