// 音声ファイルの変換と、ボードへ送るバイナリフレームの組み立て (再生の制御は inverter.js)
import { INV } from "./sim.js";

export const AUD_FRAME = 1024;   // samples per binary frame
const AUD_TARGET_S = 1.0;        // keep this much audio buffered on the device
const AUD_TARGET_MAX = 48000;    // ... but at most this many samples (device ring = 65536)
const FRAME_MAGIC = 0x5a;        // frame: 0x02 0x5A len(2) payload sum(2)  (firmware/rp2040/src/main.cpp)
export const audTarget = (fs) => Math.min(fs * AUD_TARGET_S, AUD_TARGET_MAX);
export const desiredBw = (fcAct) => Math.min(fcAct / INV.RATIO, 16000);

// 音声ファイル → int16 PCM (帯域はキャリア fcAct の 1/8 まで)。env は波形表示用の包絡線
export async function convertAudio(file, fcAct) {
  const bw = desiredBw(fcAct);
  const fs = Math.round(Math.min(48000, Math.max(4000, bw * 2.5)));
  const ctx = new AudioContext();
  const src = await ctx.decodeAudioData(await file.arrayBuffer());
  ctx.close();
  const off = new OfflineAudioContext(1, Math.ceil(src.duration * fs), fs);
  const node = off.createBufferSource();
  node.buffer = src;
  // DC 除去 (スピーカー保護) と帯域制限 (キャリアの 1/8)
  const hp = off.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 20;
  const lp1 = off.createBiquadFilter(); lp1.type = "lowpass"; lp1.frequency.value = bw * 0.9;
  const lp2 = off.createBiquadFilter(); lp2.type = "lowpass"; lp2.frequency.value = bw * 0.9;
  node.connect(hp).connect(lp1).connect(lp2).connect(off.destination);
  node.start();
  const x = (await off.startRendering()).getChannelData(0);
  let peak = 1e-9;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const g = 0.98 / peak;
  const pcm = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) pcm[i] = Math.round(x[i] * g * 32767);
  // overview envelope for the scope
  const B = 800, env = [];
  const step = Math.max(1, Math.floor(pcm.length / B));
  for (let i = 0; i < pcm.length; i += step) {
    let lo = 1, hi = -1;
    for (let j = i; j < Math.min(i + step, pcm.length); j++) { const v = pcm[j] / 32768; if (v < lo) lo = v; if (v > hi) hi = v; }
    env.push([lo, hi]);
  }
  return { pcm, fs, bw, dur: pcm.length / fs, env };
}

// pcm の offset から n サンプルを 1 フレームにする
export function audioFrame(pcm, offset, n) {
  const len = 2 * n;
  const frame = new Uint8Array(4 + len + 2);
  frame[0] = 0x02; frame[1] = FRAME_MAGIC; frame[2] = len & 0xff; frame[3] = len >> 8;
  const payload = new Uint8Array(pcm.buffer, offset * 2, len);
  frame.set(payload, 4);
  let sum = 0;
  for (let i = 0; i < len; i++) sum += payload[i];
  frame[4 + len] = sum & 0xff; frame[5 + len] = (sum >> 8) & 0xff;
  return frame;
}
