// 操作アプリの「変更前」と「変更後」に同じ操作をさせ、動作が変わっていないか比べる（リファクタリングの確認用）
//
//   node tools/compare_app.mjs <変更前の web フォルダ> <変更後の web フォルダ> [場面名,…]
//   例: git worktree add ../base main && node tools/compare_app.mjs ../base/app/web app/web
//
// 各操作のあとの DOM・配置とスタイル・波形の画素・localStorage・ボードへの送信内容を比べる。違えば操作名を表示して終了コード 1。
// あわせて、変更後のアプリがオフライン（sw.js の FILES）でも起動するかを確かめる。
// 実機の代わりに、下の fakeBoard() がファームウェアの応答をまねる。必要なもの: Node.js、playwright
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
               ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

async function serve(dir) {
  const srv = createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    try {
      const body = await readFile(path.join(dir, p.endsWith("/") ? p + "index.html" : p));
      res.writeHead(200, { "content-type": MIME[path.extname(p) || ".html"] || "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => srv.listen(0, r));
  return srv;
}

// ブラウザの中で動く偽の時計。window.__run(ms) で進めたときだけ時間が流れるので、毎回まったく同じ結果になる
function fakeClock() {
  let now = 0, seq = 0;
  const timers = new Map();
  const add = (f, ms, every = 0, a = []) => { timers.set(++seq, { f, a, at: now + Math.max(0, ms || 0), every, id: seq }); return seq; };
  const del = (id) => { timers.delete(id); };
  window.setTimeout = (f, ms, ...a) => add(f, ms, 0, a);
  window.setInterval = (f, ms, ...a) => add(f, ms, Math.max(1, ms), a);
  window.requestAnimationFrame = (f) => add(() => f(now), 16);
  window.clearTimeout = window.clearInterval = window.cancelAnimationFrame = del;
  performance.now = () => now;
  // シリアルの受け渡しは本物の非同期処理なので、終わるのを待ってから次へ進む
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
  };
  window.__run = async (ms) => {
    const end = now + ms;
    await settle();
    for (;;) {
      const t = [...timers.values()].filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!t) break;
      now = Math.max(now, t.at);
      if (t.every) t.at = now + t.every; else timers.delete(t.id);
      t.f(...t.a);
      await settle();
    }
    now = end;
  };
}

// 全要素の配置と計算済みスタイル (疑似要素を含む)
function styles() {
  const PROPS = ("display position visibility opacity color background-color background-image border-top border-right border-bottom border-left " +
    "border-radius box-shadow outline font-family font-size font-weight line-height letter-spacing text-align text-transform white-space overflow-x " +
    "overflow-y margin padding gap grid-template-columns grid-column flex align-items justify-content accent-color cursor transform z-index " +
    "touch-action user-select content").split(" ");
  const out = [];
  for (const e of document.querySelectorAll("body, body *")) {
    const r = e.getBoundingClientRect();
    out.push(e.tagName, r.x, r.y, r.width, r.height);
    for (const pseudo of [null, "::before"]) { const c = getComputedStyle(e, pseudo); if (!pseudo || c.content !== "none") for (const k of PROPS) out.push(c.getPropertyValue(k)); }
  }
  return out;
}

// ブラウザの中で動く偽のボード (Web Serial)。送信内容は window.__tx に残す
function fakeBoard() {
  window.__tx = [];
  const now = () => performance.now();
  const b = { st: "OFF", mode: "3P", fc: 20000, f: 0, ftgt: 0, m: 0, mtgt: 0, th: 0, dir: "FWD", acc: 100, lim: 0.8,
              t: 0, after: "IDLE", end: 0, fault: "NONE", estop: 0, fill: 0, fs: 0 };
  let ctl;
  const say = (s) => ctl && ctl.enqueue(new TextEncoder().encode(s + "\r\n"));
  const step = () => {
    const dt = (now() - b.t) / 1000; b.t = now();
    const to = (x, y, r) => (x < y ? Math.min(y, x + r * dt) : Math.max(y, x - r * dt));
    if (b.st === "PRECHARGE") b.st = "IDLE";
    if (b.st === "RUN") b.f = to(b.f, b.ftgt, b.acc);
    if (["RUN", "DC", "AUDIO", "RAMPDOWN"].includes(b.st)) b.m = to(b.m, b.mtgt, 2);
    if (b.st === "RAMPDOWN" && b.m === 0) { b.st = b.after; b.f = b.ftgt = 0; }
    if (b.st === "AUDIO") b.fill = Math.max(0, b.fill - b.fs * dt);
  };
  const inv = () => say(`OK INV state=${b.st} mode=${b.mode} fc=${b.fc.toFixed(1)} top=5000 f=${b.f.toFixed(3)} ftgt=${b.ftgt.toFixed(3)}` +
    ` m=${b.m.toFixed(3)} mtgt=${b.mtgt.toFixed(3)} theta=${b.th.toFixed(1)} dir=${b.dir} sd=${b.st === "OFF" ? 0 : 1} fault=${b.fault}` +
    ` estop=${b.estop} dmin=2.00 accel=${b.acc.toFixed(1)} mlim=${b.lim.toFixed(2)} abad=0${b.st === "DC" ? " dcleft=5.0" : ""}`);
  const command = (line) => {
    step();
    const a = line.trim().split(/\s+/);
    if (a[0] === "ID") return say("OK ID FGEN-RP2040 v2 sys=200000000 inv=1");
    if (a[0] === "STATUS") { say("OK PWM OFF"); say("OK WAVE OFF"); return inv(); }
    if (a[0] === "PWM") return say(a[1] === "OFF" ? "OK PWM OFF" : `OK PWM ON f=${a[1]} duty=${a[2]} mode=HW top=999 div=1 steps=1000 clamped=0`);
    if (a[0] === "WAVE") return say(a[1] === "OFF" ? "OK WAVE OFF" : `OK WAVE ON type=${a[1]} f=${a[2]} n=390 fs=390000 carrier=390625 amp=${a[3]} ofs=${a[4]} clamped=1`);
    const down = (next) => { b.mtgt = 0; b.after = next; b.st = "RAMPDOWN"; };
    switch (a[1]) {
      case "MODE": b.mode = a[2]; break;
      case "CARRIER": b.fc = +a[2]; break;
      case "DIR": b.dir = a[2]; break;
      case "LIMIT": b.lim = a[2] === "UNLOCK" ? 0.99 : 0.8; break;
      case "ENABLE": b.st = "PRECHARGE"; b.fault = "NONE"; b.estop = 0; break;
      case "DISABLE": if (["RUN", "DC", "AUDIO"].includes(b.st)) down("OFF"); else b.st = "OFF"; break;
      case "STOP": down("IDLE"); break;
      case "RUN": b.st = "RUN"; b.ftgt = +a[2]; b.mtgt = +a[3]; b.acc = +a[4]; break;
      case "DC": b.st = "DC"; b.th = +a[2]; b.mtgt = +a[3]; break;
      case "AUDIO":
        if (a[2] === "STOP") { down("IDLE"); break; }
        b.st = "AUDIO"; b.fs = +a[3]; b.mtgt = +a[5]; break;
    }
    inv();
  };
  window.__board = {
    say, estop() { b.st = "FAULT"; b.fault = "ESTOP"; b.estop = 1; b.m = b.f = 0; say("EVT INV FAULT ESTOP"); inv(); },
    unplug() { ctl.error(new Error("lost")); ctl = null; },
  };
  let text = "";
  const write = (u8) => {
    if (u8[0] === 2) {
      let h = 0; for (const x of u8) h = (h * 31 + x) >>> 0;
      window.__tx.push(`<frame ${u8.length} ${h}>`);
      step(); b.fill += (u8.length - 6) / 2; say(`AUD fill=${Math.round(b.fill)} free=0 under=0 drop=0 bad=0`);
      return;
    }
    text += new TextDecoder().decode(u8);
    for (let i; (i = text.indexOf("\n")) >= 0; text = text.slice(i + 1)) { window.__tx.push(text.slice(0, i)); command(text.slice(0, i)); }
  };
  const port = {
    async open() { this.readable = new ReadableStream({ start(c) { ctl = c; } }); this.writable = new WritableStream({ write }); },
    async setSignals() {}, async close() { ctl = null; },
  };
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => ({ released: false, release: async () => {} }) } });
  Object.defineProperty(navigator, "serial", { configurable: true, value: { requestPort: async () => port } });
}

// 1 秒の合成音 (WAV、16 bit モノラル)
function wav() {
  const n = 16000, b = Buffer.alloc(44 + 2 * n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + 2 * n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(n, 24); b.writeUInt32LE(2 * n, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i * 0.17) + 6000 * Math.sin(i * 0.031)), 44 + 2 * i);
  return b;
}

const hash = (x) => createHash("sha1").update(x).digest("hex").slice(0, 12);

async function scenario(browser, dir, part) {
  const srv = await serve(dir);
  const phone = part === "phone";
  const ctx = await browser.newContext({ viewport: phone ? { width: 400, height: 800 } : { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const log = [], errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); d.accept(); });
  await page.addInitScript(fakeClock);
  await page.addInitScript(fakeBoard);
  const url = `http://127.0.0.1:${srv.address().port}/`;

  const snap = async (name, ms = 400) => {
    await page.evaluate((x) => window.__run(x), ms);
    const s = await page.evaluate(() => ({
      dom: document.body.innerHTML,
      forms: JSON.stringify([...document.querySelectorAll("input:not([type=file]),select")].map((e) => [e.value, e.checked, e.disabled])),
      store: JSON.stringify(Object.entries(localStorage).sort()),
      tx: JSON.stringify(window.__tx.splice(0)),
      scope: document.querySelector("#scope").toDataURL(),
    }));
    s.dom = s.dom.replace(/<!--.*?-->/gs, "");
    s.scope = hash(s.scope);
    s.css = hash((await page.evaluate(styles)).join("|"));
    if (process.env.VERBOSE) console.log(part, name);
    log.push({ name, ...s, errors: JSON.stringify(errors.splice(0)) });
  };
  const click = async (sel, name = sel, ms) => {
    // 要素が隠れていてもアプリの処理は同じなので、DOM のクリックを直接送る
    const ok = await page.evaluate((q) => { const e = document.querySelector(q); if (!e || e.disabled) return false; e.click(); return true; }, sel);
    await snap(ok ? name : `${name} (押せない)`, ms);
  };
  const setVal = async (sel, v, ev = "change") => {
    await page.evaluate(([q, x, t]) => { const e = document.querySelector(q); e.value = x; e.dispatchEvent(new Event(t, { bubbles: true })); }, [sel, v, ev]);
    await snap(`${sel} = ${v}`);
  };
  const key = (k, ch) => click(`#front [data-key="${k}"]${ch ? `[data-ch="${ch}"]` : ""}`, `キー ${k}${ch || ""}`);
  // 今のメニューのソフトキーを順に押し、選択肢・数値入力もすべて試す
  const softkeys = async (label) => {
    for (let i = 0; i < 6; i++) {
      const sk = `.softkey:nth-of-type(${i + 1})`;
      await click(sk, `${label} ソフトキー ${i + 1}`, 100);
      const n = await page.locator("#popup .pop-item").count();
      for (let j = 0; j < n; j += Math.max(1, Math.floor(n / 4))) {
        if (j) await click(sk, `${label} ${i + 1} 開く`, 100);
        await click(`#popup .pop-item:nth-of-type(${j + 1})`, `${label} ${i + 1} 選択肢 ${j + 1}`, 300);
      }
      if (await page.locator("#popup .pop-step").count()) await click("#popup .pop-step:last-child", `${label} ${i + 1} ＋`, 300);
      await page.keyboard.press("Escape");
    }
  };
  const canvas = async (dx, dy, tx, ty) => {
    const b = await page.locator("#scope").boundingBox();
    const at = (x, y) => [b.x + x * b.width, b.y + y * b.height];
    await page.mouse.move(...at(dx, dy));
    await page.mouse.down();
    if (tx !== undefined) await page.mouse.move(...at(tx, ty), { steps: 4 });
    await page.mouse.up();
    await snap(`画面 (${dx}, ${dy})${tx === undefined ? " クリック" : ` → (${tx}, ${ty})`}`);
  };
  const until = async (f) => { for (let i = 0; i < 400; i++) { if (await page.evaluate(f)) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`待っても終わらない: ${f}`); };
  const connect = async () => {
    await page.evaluate(() => document.querySelector("#connect").click());
    await until(() => window.__tx.length >= 2);
    await snap("接続");
  };

  const noAnim = () => page.addStyleTag({ content: "*, *::before { transition: none !important; animation: none !important }" });
  await page.goto(url);
  await noAnim();
  await snap("起動");

  if (part === "menu1") {
    for (const m of ["gen1", "gen2", "meas", "cursor"]) { await key(m); await softkeys(m); }
  } else if (part === "menu2") {
    for (const m of ["fft", "trig", "horiz", "disp"]) { await key(m); await softkeys(m); }
  } else if (part === "ch") {
    for (const c of ["1", "2", "3", "4", "M"]) { await key("ch", c); await softkeys(`ch${c}`); }
  } else if (part === "phone") {
    for (const m of ["gen1", "gen2", "inv", "util"]) { await key(m); await click(".softkey:nth-of-type(3)", `${m} 3`); }
    await connect();
    await key("inv");
    await click(".inv-enable");
    await click(".inv-run");
  } else if (part === "store") {
    // 旧形式の保存データ・壊れた保存データからの起動
    for (const [k, v] of [["旧形式", { method: "usb", view: 1, scope: { mode: "inv", panel: "inv", fft: { on: true, span: 0.5, src: "M" } } }], ["壊れた値", "{"]]) {
      await page.evaluate((s) => { localStorage.clear(); localStorage.setItem("fgen-ui-v1", s); localStorage.setItem("fgen-inv-v1", s === "{" ? s : '{"mode":"1P","m":0.7}'); },
                          typeof v === "string" ? v : JSON.stringify(v));
      await page.reload();
      await noAnim();
      await snap(`${k}から起動`);
    }
  } else if (part === "link") {
    for (const s of ["1234", "50000", "0"]) await setVal('.freq[data-ch="pwm"] .num', s);
    await setVal('.freq[data-ch="pwm"] .range', "300", "input");
    await setVal('.pct[data-key="duty"] .range', "33.3", "input");
    await connect();
    await click("#pwm-on"); await setVal('.pct[data-key="duty"] .num', "12.5"); await click('.pct[data-key="duty"] .chip');
    await click("#pwm-on");
    await key("gen2"); await click("#wave-on"); await click('#wave-type [data-v="SAW"]'); await setVal('.pct[data-key="amp"] .num', "60");
    await softkeys("gen2 接続中");
    await click("#wave-on");
    await page.evaluate(() => window.__board.say("ERR unknown command")); await snap("エラー応答");
    await key("util"); await setVal("#method", "serial"); await softkeys("util");       // 切断 → 再接続を含む
    await click("#connect", "接続の切り替え");
  } else if (part === "scope") {
    await canvas(0.95, 0.75); await canvas(0.05, 0.75); await canvas(0.5, 0.01, 0.3, 0.05);
    await key("trig"); await canvas(0.99, 0.355, 0.9, 0.2);
    await key("cursor"); await click(".softkey:nth-of-type(1)"); await click("#popup .pop-item:nth-of-type(4)");
    await canvas(0.35, 0.5, 0.2, 0.5); await canvas(0.5, 0.6, 0.5, 0.8);
    await key("fft"); await canvas(0.95, 0.8); await canvas(0.5, 0.6); await canvas(0.5, 0.97);
    await page.mouse.wheel(0, -120); await snap("ホイール");
    await key("run"); await key("gen2"); await key("run"); await key("auto");
  } else if (part === "inv") {
    await key("inv"); await softkeys("inv 未接続");
    await setVal('.ctl[data-k="f"] .num', "2000"); await setVal('.ctl[data-k="f"] .num', "111"); await setVal('.ctl[data-k="fc"] .range', "900", "input");
    await setVal(".inv-accel", "40"); await setVal(".inv-vbus", "24");
    await connect();
    await click(".inv-enable"); await click(".inv-run", "運転", 700); await setVal('.ctl[data-k="m"] .range', "400", "input");
    await setVal('.ctl[data-k="fc"] .num', "15"); await snap("加速中", 1500);
    await click(".inv-unlock"); await setVal('.ctl[data-k="m"] .num', "0.95"); await click(".inv-unlock");
    await click(".inv-stop", "停止", 1200); await click('.inv-dir [data-v="REV"]'); await click(".inv-dc"); await click('.inv-jog [data-d="30"]');
    await click('.inv-jog [data-a="180"]', "180°", 1500);
    await page.evaluate(() => window.__board.say("EVT INV DC TIMEOUT")); await snap("DC タイムアウト");
    await page.evaluate(() => window.__board.estop()); await snap("非常停止");
    await page.evaluate(() => window.__board.say("ERR INV not ready (enable first)")); await snap("INV エラー");
    await click(".inv-enable", "復帰"); await click(".inv-disable"); await key("disp"); await softkeys("disp 接続中");
    await page.evaluate(() => window.__board.unplug()); await snap("ケーブルが抜けた");
  } else if (part === "audio") {
    await key("inv"); await connect();
    await click('.inv-mode [data-v="1P"]'); await click(".inv-enable");
    await page.setInputFiles(".inv-file", { name: "test.wav", mimeType: "audio/wav", buffer: wav() });
    await until(() => /帯域|変換でき/.test(document.querySelector(".inv-audinfo").textContent));
    await snap("音声を変換");
    await click(".inv-play", "再生", 600); await setVal('.ctl[data-k="audM"] .range', "700", "input"); await snap("再生中", 800);
    await page.evaluate(() => window.__board.say("EVT INV AUDIO END")); await snap("再生終了");
    await click(".inv-stop", "停止", 1000); await click(".inv-loop"); await click(".inv-play", "ループ再生", 1500); await click(".inv-astop", "音声停止", 800);
    await setVal('.ctl[data-k="fc"] .num', "60"); await page.evaluate(() => document.querySelector(".inv-play").click());   // 帯域が変わったので再変換される
    await until(() => window.__tx.some((x) => x.startsWith("INV AUDIO START")));
    await snap("再変換して再生", 600);
  }
  await ctx.close();
  srv.close();
  return log;
}

async function offline(browser, dir) {
  const srv = await serve(dir);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const url = `http://localhost:${srv.address().port}/`;
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  // ネット優先の処理が追加でためた分を消し、FILES に書いたものだけで動くかを見る
  await page.evaluate(async () => {
    const sw = await (await fetch("sw.js")).text();
    const files = new Set(eval(sw.match(/const FILES = (\[[\s\S]*?\]);/)[1]).map((f) => new URL(f, location.href).href));
    for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) if (!files.has(r.url)) await c.delete(r); }
  });
  srv.closeAllConnections(); srv.close();
  const failed = [];
  page.on("requestfailed", (r) => failed.push(r.url()));
  page.on("pageerror", (e) => failed.push(String(e)));
  await page.reload();
  const ok = await page.waitForFunction(() => document.querySelectorAll(".softkey").length === 6, null, { timeout: 5000 }).then(() => true, () => false);
  const styled = await page.evaluate(() => getComputedStyle(document.querySelector(".inst")).display === "grid");
  await ctx.close();
  return ok && styled && !failed.length ? "" : `オフラインで起動できない: ${failed.join(", ") || "表示が崩れている"}`;
}

const [before, after, only] = process.argv.slice(2);
if (!before || !after) { console.error("使い方: node tools/compare_app.mjs <変更前の web> <変更後の web>"); process.exit(2); }
const browser = await chromium.launch();
let bad = 0, total = 0;
const PARTS = ["menu1", "menu2", "ch", "scope", "link", "inv", "audio", "phone", "store"].filter((p) => !only || only.split(",").includes(p));
const run = async (part) => {
  const [a, b] = await Promise.all([scenario(browser, before, part), scenario(browser, after, part)]);
  const diffs = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const keys = Object.keys(a[i] || b[i]).filter((k) => (a[i] || {})[k] !== (b[i] || {})[k]);
    if (keys.length) diffs.push(`  ${part} #${i} ${(b[i] || a[i]).name}: ${keys.map((k) => (["dom", "css", "scope"].includes(k) ? k : `${k}\n    前 ${String(a[i]?.[k]).slice(0, 200)}\n    後 ${String(b[i]?.[k]).slice(0, 200)}`)).join(", ")}`);
  }
  const tx = b.reduce((n, s) => n + JSON.parse(s.tx).length, 0), er = b.filter((s) => /Error|error/.test(s.errors)).length;
  console.log(`${part}: ${b.length} 操作、送信 ${tx} 件、アプリのエラー ${er} 件 → ${diffs.length ? `違い ${diffs.length} 件` : "一致"}`);
  if (diffs.length) console.log(diffs.slice(0, 3).join("\n"));
  bad += diffs.length; total += b.length;
};
await Promise.all([0, 1, 2].map(async () => { while (PARTS.length) await run(PARTS.shift()); }));   // 3 場面ずつ並列
const off = await offline(browser, after);
console.log(off || "オフライン起動: OK");
await browser.close();
console.log(bad || off ? "動作が変わっています" : `全 ${total} 操作が一致`);
process.exit(bad || off ? 1 : 0);
