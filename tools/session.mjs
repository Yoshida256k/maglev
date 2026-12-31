// 地上のボードとのやり取り 1 回分：つなぐ、設定を読む、合図を送り続ける、模擬走行に切り替える。bench.mjs と check_autocal.mjs が使う
import path from "node:path";
import { pathToFileURL } from "node:url";
import { realBoard, ROOT } from "./board.mjs";

export { ROOT };
export const js = (f) => import(pathToFileURL(path.join(ROOT, "app/web/js/drive", f)).href);
const { Talk } = await js("record.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 戻り値：{ talk, log（送った命令と返事）, params()（今の設定）, reload(), cancelled(), stop()（中止）, close() }
export async function connect() {
  const b = realBoard("ground"), log = [], t0 = Date.now(), quiet = /^(OK INV state=|OK INV SENS|PRM |REC |OK INV REC|\[ground\])/;
  const at = () => ((Date.now() - t0) / 1000).toFixed(3).padStart(8);
  const talk = new Talk((c) => { if (!/^INV (STATUS|BEAT|REC|SENS)/.test(c)) log.push(`${at()} > ${c}`); b.write(c + "\n"); });
  const params = {};
  let buf = "", stop = false;
  b.onData = (t) => {
    buf += t;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const l = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      const m = l.match(/^PRM (\w+)=(\S+) /);
      if (m) params[m[1]] = +m[2];
      if (l && !quiet.test(l)) log.push(`${at()} < ${l}`);
      talk.feed(l);
    }
  };
  await sleep(700);
  const beat = setInterval(() => b.write("INV BEAT\n"), 100);          // 合図。この道具が止まったら、地上が減速して止める
  const io = { talk, log, params: () => params, cancelled: () => stop, stop: (v = true) => { stop = v; },
    reload: async () => { await talk.ask("INV GET", "OK INV GET", 5000); return params; },
    close: async () => { clearInterval(beat); b.write("INV BEAT 0\n"); await sleep(100); await Promise.race([b.close(), sleep(1500)]); } };
  await io.reload();
  // 地上か台車が起動したばかりだと、無線がつながるまで数秒かかる。つながらなくても先へ進む（台車がいなくても使える命令がある）
  for (const end = performance.now() + 12000; performance.now() < end; await sleep(300)) {
    const m = (await talk.ask("INV STATUS", /^OK INV state=/).catch(() => "")).match(/ age_ms=([\d.]+)/);
    if (m && +m[1] < 20) break;
  }
  return io;
}

const OK = /^(OK INV|ERR INV)/;
export async function ask(io, c) { const r = await io.talk.ask(`INV ${c}`, OK); if (r.startsWith("ERR")) throw new Error(r); return r; }
export async function clear(io) { for (const c of ["RESET", "DISABLE"]) await io.talk.ask(`INV ${c}`, OK); }      // FAULT なら解除する
export async function cart(io, c) { const r = await io.talk.ask(`INV CART ${c}`, /^(CART (OK|ERR)|ERR INV)/); if (!r.startsWith("CART OK")) throw new Error(r); return r; }

export const TRUTH = "0.3 0.3 0.16 1.3 1";      // 模擬の台車：逆起電力、重さ、摩擦、素子で減る電圧、引っかかりの倍率
export async function simOn(io, truth = TRUTH, offset = 0) {
  const P = io.params();
  await clear(io);
  await ask(io, "SIM 1");
  for (const c of ["SIM 0", `SIM RAIL ${P.L_RAIL_MM} ${P.TAU_MM} ${P.L_CART_MM} ${P.R_COIL} ${P.L_COIL}`, `SIM CART ${truth}`, `SIM OFFSET ${offset}`, "SIM 1", "SIM HALL 1", "HALL WAVE 76"]) await cart(io, c);
}
export async function simOff(io) { await clear(io).catch(() => {}); await cart(io, "SIM 0").catch(() => {}); await ask(io, "SIM 0").catch(() => {}); }
