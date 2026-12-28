// 運転の記録（地上の PSRAM に残る、1 ms ごとの値）を読む・ファイルにする。画面にもボードにも直接は触らない
//   アプリ（drive.js）と、PC・AI 用の道具（tools/bench.mjs）の両方が使う
//   元の形は firmware/s3/src/ground/rec.h。そちらを変えたら、ここも直す

// ボードとのやり取り：命令を送って、合う返事が来るまで待つ。届いた行は、呼ぶ側が feed() に渡す
//   アプリは同時に INV STATUS も送り続けているので、test には、その返事（OK INV state=）と取り違えない形を渡すこと
export class Talk {
  constructor(send) { this.send = send; this.waits = new Set(); this.now = () => performance.now(); }
  feed(line) { for (const w of [...this.waits]) w(line); }
  // cmd を送り、test（文字か正規表現）に合う行を返す。each には、待っている間に届いた行を全部渡す
  ask(cmd, test, ms = 3000, each = null) {
    const hit = typeof test === "string" ? (l) => l.startsWith(test) : (l) => test.test(l);
    return new Promise((ok, ng) => {
      const done = (f, v) => { clearTimeout(timer); this.waits.delete(w); f(v); };
      const w = (l) => { each?.(l); if (hit(l)) done(ok, l); };
      const timer = setTimeout(() => done(ng, new Error(`返事がありません（${cmd || test}）`)), ms);
      this.waits.add(w);
      if (cmd) this.send(cmd);
    });
  }
}

export const kv = (s) => Object.fromEntries([...s.matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1], m[2]]));
export const FLAG = { VALID: 1, SIM: 2, SD: 4, REV: 8, SYNCED: 16 };
// 1 ms ごとの記録の列：[名前, 位置, 読み方, 倍率]
const FAST = [["t", 0, "Uint32", 1e-6], ["x", 4, "Float32", 1], ["aux", 8, "Float32", 1], ["v", 12, "Int16", 1e-3], ["vref", 14, "Int16", 1e-3], ["m", 16, "Int16", 1 / 32768],
  ["mlim", 18, "Int16", 1 / 32768], ["f", 20, "Int16", 0.1], ["theta", 22, "Uint16", 360 / 65536], ["age", 24, "Uint16", 0.01], ["ctrl", 26, "Uint16", 1], ["relay", 28, "Uint16", 1],
  ["state", 30, "Uint8", 1], ["flags", 31, "Uint8", 1]];
const SLOW = [["t", 0, "Uint32", 1e-6], ...[1, 2, 3, 4, 5, 6].map((k) => [`h${k}`, 2 + 2 * k, "Uint16", 1]), ["amp", 16, "Uint16", 1e-3], ["ax", 18, "Int16", 1e-3], ["ay", 20, "Int16", 1e-3],
  ["az", 22, "Int16", 1e-3], ["rate", 24, "Float32", 1], ["temp", 28, "Int16", 0.1], ["flags", 30, "Uint16", 1]];
export const FAST_COLS = FAST.map((c) => c[0]), SLOW_COLS = SLOW.map((c) => c[0]);

const bytesOf = (b64) => { const s = atob(b64), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };

// 32 バイトずつの並びを、列ごとの配列にする。t は、最初の行を 0 とした秒
function columns(parts, cols, t0) {
  const n = parts.reduce((s, p) => s + p.length / 32, 0), out = { n };
  for (const [name] of cols) out[name] = new Float64Array(n);
  let i = 0, base = t0;
  for (const p of parts) {
    const d = new DataView(p.buffer, p.byteOffset, p.length);
    for (let o = 0; o < p.length; o += 32, i++) {
      for (const [name, at, type, k] of cols) out[name][i] = (type === "Uint8" ? d.getUint8(o + at) : d[`get${type}`](o + at, true)) * (name === "t" ? 1 : k);
      base ??= out.t[i];
      out.t[i] = ((out.t[i] - base) >>> 0) * 1e-6;        // micros() は約 71 分で 0 に戻るので、差で数える
    }
  }
  return [out, base];
}

// 残っている運転の一覧：{ ver, states, runs: [{ id, n, lost, sens, sens_lost, ago_s, why }] }
export async function listRuns(talk) {
  const runs = [];
  const end = kv(await talk.ask("INV REC", /^(OK INV REC ver=|ERR INV )/, 3000, (l) => { if (l.startsWith("REC RUN ")) runs.push(kv(l)); }));
  if (!end.ver) throw new Error("地上のプログラムが古いため、記録がありません");
  for (const r of runs) for (const k of Object.keys(r)) if (k !== "why") r[k] = +r[k];
  return { ver: end.ver, ok: end.ok === "1", busy: end.busy === "1", states: end.states.split(","), runs };
}

async function fetchPart(talk, what, id, from, n, step, chunk, progress) {
  const parts = [];
  for (let at = from; at + step <= n;) {
    let got = 0, bad = false;
    const end = await talk.ask(`INV REC ${what} ${id} ${at} ${chunk}${step > 1 ? ` ${step}` : ""}`, /^(OK INV REC (GET|SENS) |ERR INV REC )/, 6000, (l) => {
      const m = l.match(/^REC (\d+) (\d+) (\d+) ([A-Za-z0-9+/=]+)$/);
      if (!m || +m[1] !== id) return;
      const b = bytesOf(m[4]);
      if (bad || +m[2] !== at + got * step || b.length !== m[3] * 32) { bad = true; return; }   // 途中の行が抜けた。届いた所までを使い、続きから頼み直す
      parts.push(b);
      got += +m[3];
    });
    if (end.startsWith("ERR")) throw new Error(`記録を読めません（${end.slice(12)}）`);
    if (!got && +kv(end).n === 0) break;
    at += got * step;
    progress?.(Math.min(1, (at - from) / Math.max(1, n - from)));
  }
  return parts;
}

// 1 つの運転を読む。step：何 ms ごとにするか。chunk：1 回に頼む個数（Bluetooth では小さく）
export async function fetchRun(talk, run, { step = 1, chunk = 400, progress } = {}) {
  const f = await fetchPart(talk, "GET", run.id, Math.ceil(run.lost / step) * step, run.n, step, chunk, progress);
  const s = await fetchPart(talk, "SENS", run.id, run.sens_lost, run.sens, 1, Math.min(chunk, 100));
  const [fast, t0] = columns(f, FAST), [slow] = columns(s, SLOW, t0);
  return { id: run.id, why: run.why, step, lost: run.lost, fast, slow };
}

// 模擬走行の記録か。画面や命令の状態ではなく、記録に付いている印で決める（後から読んだときに、実機と取り違えないため）
export const isSim = (records) => records.some((r) => r.fast.flags.some((f) => f & FLAG.SIM));

// step ごとに間引く（振幅は平均、無線の古さと計算時間は最大、ほかは最後の値）。ボードの間引きと同じ
export function thin(fast, step) {
  const n = Math.floor(fast.n / step), out = { n };
  for (const c of FAST_COLS) {
    out[c] = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = i * step, b = a + step - 1;
      if (c !== "m" && c !== "age" && c !== "ctrl") { out[c][i] = fast[c][b]; continue; }
      let s = c === "m" ? 0 : -Infinity;
      for (let k = a; k <= b; k++) s = c === "m" ? s + fast[c][k] / step : Math.max(s, fast[c][k]);
      out[c][i] = s;
    }
  }
  return out;
}

const DIGITS = { t: 4, x: 3, aux: 2, v: 3, vref: 3, m: 5, mlim: 4, f: 1, theta: 1, age: 2, amp: 3, ax: 3, ay: 3, az: 3, rate: 2, temp: 1 };
export function toCsv(d, cols = FAST_COLS) {
  const out = [cols.join(",")];
  for (let i = 0; i < d.n; i++) out.push(cols.map((c) => +d[c][i].toFixed(DIGITS[c] ?? 0)).join(","));
  return out.join("\n") + "\n";
}
export function fromCsv(text) {
  const rows = text.trim().split(/\r?\n/), cols = rows[0].split(","), n = rows.length - 1, out = { n };
  for (const c of cols) out[c] = new Float64Array(n);
  for (let i = 0; i < n; i++) rows[i + 1].split(",").forEach((v, k) => { out[cols[k]][i] = +v; });
  return out;
}
