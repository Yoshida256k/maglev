// 走行の画面の「センサーと状態」：台車のホールセンサー・IMU（INV SENS の返事）と、地上のボード（INV STATUS の返事）の今の値
import { $, $$ } from "../util.js";

const OLD_MS = 1000;                  // これより古い値は、古いと知らせる
const V_LO = 1000, V_HI = 2300;       // ホールセンサーの点を動かす範囲 [mV]

const num = (id, name, unit = "") => `<div class="s-val"><span>${name}</span><b class="s-${id}">–</b><small>${unit}</small></div>`;

const fix = (v, n) => (+(+v).toFixed(n) || 0).toFixed(n);   // -0.0 と出さない

export function createSensors(root) {
  root.innerHTML = `
    <summary>センサーと状態 <span class="tag s-age"></span></summary>
    <div class="s-group s-cart">
      <h3>ホールセンサー <span class="pill s-hall">–</span></h3>
      <div class="s-bars">${[1, 2, 3, 4, 5, 6].map((n) => `<div class="s-bar"><span>${n}</span><i><em></em></i><b>–</b></div>`).join("")}</div>
      <p class="note">点が動く範囲は ${V_LO}〜${V_HI} mV。<span class="s-hallnote"></span></p>
      <div class="s-vals">${num("amp", "読み取りの強さ", "1 前後が正常")}${num("x", "位置", "mm")}</div>
    </div>
    <div class="s-group s-cart">
      <h3>IMU <span class="pill s-imu">–</span></h3>
      <div class="s-vals">${num("rate", "回る速さ", "°/s")}${num("yaw", "向き", "°")}${num("temp", "温度", "℃")}${num("ax", "加速度 X", "g")}${num("ay", "加速度 Y", "g")}${num("az", "加速度 Z", "g")}</div>
      <p class="note s-imunote"></p>
    </div>
    <div class="s-group">
      <h3>台車との無線・地上のボード <span class="pill s-out">–</span></h3>
      <div class="s-vals">${num("lag", "台車の値の古さ", "ms")}${num("v", "速度", "km/h")}${num("f", "周波数", "Hz")}${num("m", "強さ m")}${num("mlim", "m の上限")}${num("theta", "電気角", "°")}${num("amps", "電流（計算値）", "A")}${num("us", "計算時間の平均", "µs")}${num("usmax", "計算時間の最大", "µs")}${num("stop", "非常停止スイッチ")}</div>
    </div>
    <div class="s-group">
      <h3>母線 <span class="pill s-ina">–</span></h3>
      <div class="s-vals">${num("ibus", "電流（平均）", "A")}${num("ibusmax", "電流（最大）", "A")}${num("vbus", "電圧", "V")}${num("pbus", "電力", "W")}</div>
      <p class="note s-inanote"></p>
    </div>
    <div class="s-group">
      <h3>マイコンの温度 <span class="tag">チップの中</span></h3>
      <div class="s-vals">${num("tcart", "台車", "℃")}${num("tground", "地上", "℃")}${num("tbridge", "通信用", "℃")}</div>
    </div>`;
  const text = (s, t) => { const e = $(s, root); if (e.textContent !== t) e.textContent = t; };
  const pill = (s, t, cls) => { text(s, t); $(s, root).className = `pill ${cls} ${s.slice(1)}`; };
  const bars = $$(".s-bar", root);

  // k：INV SENS の値（なければ null）、gone：受けてからの時間 [ms]、d：INV STATUS の値、live：地上から返事がある
  // cur：電流の計算値（field.js）、radioMs：無線が切れたとみなす時間、known：地上のプログラムが INV SENS を知っている
  function paint({ k, gone, d, live, cur, radioMs, known, vdc }) {
    const age = k ? +k.age_ms + gone : Infinity, ok = live && k && +k.age_ms < 99999, old = ok && age > OLD_MS;
    text(".s-age", !live ? "" : !known ? "地上のプログラムが古いため、センサーの値を出せません" : !ok ? "台車から届いていません" : old ? `${(age / 1000).toFixed(0)} 秒前の古い値` : "今の値");
    $$(".s-cart", root).forEach((e) => e.classList.toggle("old", !ok || old));

    const read = ok && k.hread === "1", hall = ok && k.hall === "1", v = read ? k.v.split(",") : [];
    const sim = ok && k.hsim === "1" ? "・模擬の値" : "";
    if (!ok) pill(".s-hall", "–", "");
    else if (k.hbusy === "1") pill(".s-hall", `校正中${sim}`, "warn");
    else if (hall) pill(".s-hall", `${!read ? "読めていない" : d.pos === "1" ? "使用中" : "使用中・位置なし"}${sim}`, read && d.pos === "1" ? "on" : "warn");
    else pill(".s-hall", `使っていない（${k.hcal === "1" ? "校正済み" : "未校正"}）${sim}`, "");
    bars.forEach((e, i) => {
      const mv = v[i];
      e.classList.toggle("none", mv === undefined);
      $("em", e).style.left = `${Math.min(Math.max((mv - V_LO) / (V_HI - V_LO), 0), 1) * 100 || 0}%`;
      const t = mv === undefined ? "–" : `${mv} mV`;
      if ($("b", e).textContent !== t) $("b", e).textContent = t;
    });
    text(".s-hallnote", read && k.hcal !== "1" && !sim ? "つながっていないピンも、浮いた電圧が数字で出ます。" : "");
    text(".s-amp", hall && read && +k.amp ? (+k.amp).toFixed(2) : "–");
    text(".s-x", d.pos === "1" && live ? (+d.x).toFixed(1) : "–");

    const imu = ok && k.imu === "1", acc = imu ? k.acc.split(",") : [];
    pill(".s-imu", !ok ? "–" : !imu ? "見つからない" : k.clip === "1" ? "測れる範囲を超えた" : k.ion === "1" ? "使用中" : "正常", !imu ? "" : k.clip === "1" ? "warn" : "on");
    text(".s-rate", imu ? fix(k.rate, 1) : "–");
    text(".s-yaw", imu ? fix(k.yaw, 1) : "–");
    // 母線（INA226）。設定の VDC が実際より小さいと、電流の制限が甘くなる
    const bus = live && d.ina === "1", off = bus && +d.vbus > 1 && Math.abs(d.vbus - vdc) > vdc * 0.05;
    pill(".s-ina", !live || d.ina === undefined ? "–" : bus ? "測定中" : "INA226 なし", bus ? "on" : "");
    text(".s-ibus", bus ? fix(d.ibus, 2) : "–");
    text(".s-ibusmax", bus ? fix(d.ibus_max, 2) : "–");
    text(".s-vbus", bus ? fix(d.vbus, 2) : "–");
    text(".s-pbus", bus ? fix(d.pbus, 1) : "–");
    text(".s-inanote", !live ? "" : d.ina === undefined ? "地上のプログラムの書き込みが必要。" : !bus ? "付いていなくても、ほかの動きは変わらない。" : off ? `測った電圧が、設定の VDC（${vdc} V）と違う。電流の制限に使う値なので、合わせること。` : "コイルの電流ではなく、インバーターに入る電流の平均。");

    const deg = (v) => (+v ? (+v).toFixed(1) : "–");             // 0 は、まだ測っていないか、届いていない
    text(".s-temp", imu ? deg(k.temp) : "–");
    text(".s-tcart", ok && !old ? deg(k.chip) : "–");
    text(".s-tground", live ? deg(d.chip_c) : "–");
    text(".s-tbridge", live ? deg(d.bridge_c) : "–");
    ["ax", "ay", "az"].forEach((n, i) => text(`.s-${n}`, acc[i] === undefined ? "–" : fix(acc[i], 2)));
    text(".s-imunote", !ok ? "" : !imu ? "なくても、ほかの動きは変わりません。" : `${k.ical === "1" ? "" : "未校正なので、向きは止まっていても少しずつずれます。"}${+k.err ? `読み取りの失敗 ${k.err} 回。` : ""}`);

    const lost = !(+d.age_ms <= radioMs), sd = d.sd === "1";
    pill(".s-out", !live ? "–" : sd ? "出力 ON" : "出力 OFF", live && sd ? "warn" : "");
    text(".s-lag", !live ? "–" : +d.age_ms >= 99999 ? "届いていない" : (+d.age_ms).toFixed(1));
    text(".s-v", live && d.pos === "1" && !lost ? fix(d.v * 3.6, 1) : "–");
    text(".s-f", live ? fix(d.f, 1) : "–");
    text(".s-m", live ? fix(d.m, 3) : "–");
    text(".s-mlim", live ? fix(d.mlim, 3) : "–");
    text(".s-theta", live && sd ? (+d.theta).toFixed(0) : "–");
    text(".s-amps", !live ? "–" : `${cur.amp && cur.over ? "≤ " : ""}${Math.abs(cur.amp).toFixed(2)}`);
    text(".s-us", (live && d.ctrl_us) || "–");
    text(".s-usmax", (live && d.ctrl_max_us) || "–");
    text(".s-stop", !live ? "–" : d.estop === "1" ? "押されている" : "戻っている");
  }
  return { paint };
}
