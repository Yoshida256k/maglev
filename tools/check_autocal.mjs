// 自動校正（app/web/js/drive/autocal.js）を、USB につないだ地上と台車のボードで確かめる。台車は模擬走行。約 5 分
//   node tools/check_autocal.mjs            全部
//   node tools/check_autocal.mjs --part 1   値の違う台車 3 通りで、求めた値が合うか（約 4 分）
//   node tools/check_autocal.mjs --part 2   わざと異常を起こして、止まって設定が元に戻るか（約 1.5 分）
// モニターとアプリは閉じ、インバーターは外しておくこと。必要なもの：Node.js、PlatformIO（firmware/s3/ports.local.ini）
import { connect, simOn, simOff, ask, clear, cart, js } from "./session.mjs";
import { realBoard } from "./board.mjs";

const { autocal } = await js("autocal.js"), { kv } = await js("record.js");
const PART = process.argv.includes("--part") ? process.argv[process.argv.indexOf("--part") + 1] : "", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ng = 0;
const check = (name, ok, more = "") => { if (!ok) ng++; console.log(`${ok ? "OK" : "NG"}  ${name}${more !== "" ? `  (${more})` : ""}`); };
const io = await connect();
await clear(io); await ask(io, "DEFAULTS"); await io.reload();
const first = JSON.stringify(io.params());
const start = (mass, onStage) => autocal({ talk: io.talk, params: io.params, mass, place: 330, sim: true, wire: false, onStage, cancelled: io.cancelled });
const same = async () => { await io.reload(); return JSON.stringify(io.params()) === first; };

if (PART !== "2") for (const [name, truth, offset] of [["丸磁石 2 枚", "0.3 0.3 0.16 1.3 1", 0], ["角形の磁石・取り付けが 5° ずれ", "0.41 0.32 0.14 1.3 1", 5], ["重く摩擦が大きい・−8° ずれ", "0.35 0.42 0.3 1 0.8", -8]]) {
  const [ke, kg, fric, drop] = truth.split(" ").map(Number);
  await simOn(io, truth, offset);
  try {
    const r = await start(kg), p = r.plant, near = (a, b, t) => Math.abs(a - b) <= t;
    check(`${name}：逆起電力が 5 % 以内`, near(p.ke, ke, 0.05 * ke), `${p.ke.toFixed(3)}（本当は ${ke}）`);
    check("　素子で減る電圧が 0.1 V 以内", near(p.drop, drop, 0.1), `${p.drop.toFixed(2)}（${drop}）`);
    check("　摩擦が 0.02 N 以内", near(p.fric, fric, 0.02), `${p.fric.toFixed(3)}（${fric}）`);
    check("　電気角のずれが 6° 以内（推力の減りは 1 % 未満）", near(r.after.THETA_OFFSET, 90 + offset, 6), `${r.after.THETA_OFFSET}°（ずれ ${offset}°）`);
    check("　KE と V_DROP は、本当の値より小さい", r.after.KE < 0.9 * ke && r.after.V_DROP < 0.9 * drop, `${r.after.KE}・${r.after.V_DROP}`);
    check("　3 分以内に終わり、行きすぎが 10 mm 以内、ずれが 5 mm 以内", r.seconds < 180 && r.verify.over < 10 && r.verify.err <= 5, `${r.seconds.toFixed(0)} 秒、${r.verify.over.toFixed(1)} mm、${r.verify.err.toFixed(1)} mm`);
    check("　上限・抵抗・電圧は変えない", ["M_ABS", "I_COIL_MAX", "I_INV_MAX", "R_COIL", "L_COIL", "VDC", "RADIO_TIMEOUT", "POS_TOL", "HOLD_TIMEOUT", "T_STALL"].every((k) => io.params()[k] === r.before[k]));
  } catch (e) { check(`${name}：最後まで終わる`, false, e.message); }
  await clear(io); await ask(io, "DEFAULTS"); await io.reload();
}

if (PART !== "1") {
  // 途中の段階で何かを起こし、止まることと、設定が元に戻ることを見る
  const usb = realBoard("cart");      // 走っている間は、地上が台車への命令を断るので、台車の USB から直接起こす
  const trouble = async (name, stage, act, want, state) => {
    await simOn(io);
    let done = false, msg = "";
    await start(0.3, (i, f) => { if (!done && i === stage && f >= 0) { done = true; setTimeout(act, 1500); } }).then(() => { msg = "最後まで終わった"; }, (e) => { msg = e.message; });
    io.stop(false);
    const s = kv(await io.talk.ask("INV STATUS", "OK INV state="));
    check(name, want.test(msg) && s.state === state && s.sd === "0", `${msg} → ${s.state}`);
    check("　設定が元に戻る", await same());
    await clear(io); await ask(io, "DEFAULTS"); await io.reload();
    await sleep(500);
  };
  await trouble("途中で中止", 1, () => io.stop(), /中止しました/, "OFF");
  await trouble("非常停止", 2, () => io.talk.send("INV TEST ESTOP"), /非常停止/, "FAULT");
  await trouble("無線の途切れ（位置を見て走っている間）", 3, () => usb.write("SIM MUTE 500\n"), /無線/, "FAULT");
  await simOn(io); await cart(io, "SIM LOCK 1");
  await start(0.3).then(() => check("台車が動かない", false), (e) => check("台車が動かない", /ほとんど変わりませんでした。台車が動いていなければ/.test(e.message), e.message));
  check("　設定が元に戻る", await same());
  await cart(io, "SIM LOCK 0");
  await start(5).then(() => check("重さの入れ間違い（5 kg）を断る", false), (e) => check("重さの入れ間違い（5 kg）を断る", /重さ/.test(e.message), e.message));
  await simOff(io);
  await Promise.race([usb.close(), sleep(1500)]);
  await autocal({ talk: io.talk, params: io.params, mass: 0.3, place: 330, sim: false, wire: false }).then(() => check("実機では、非常停止を押すまで始めない", false), (e) => check("実機では、非常停止を押すまで始めない", /非常停止スイッチを 1 回押して/.test(e.message), e.message));
}
await simOff(io); await ask(io, "DEFAULTS").catch(() => {});
await io.close();
console.log(ng ? `\n不合格 ${ng} 件` : "\n全部合格");
process.exit(ng ? 1 : 0);
