// INV ENABLE            全 IN = Low で SD = High → 10 ms 充電 → 全脚 50 %（FAULT のときは先に RESET）
// INV RUN <f> <m> [変化率]  3 相正弦波。f 1〜1500 Hz、m 0〜M_ABS、変化率 [Hz/s]（省略すると RAMP_F_HZ_PER_S）
// INV DC <deg> <m> [秒]  直流励磁：電気角を固定する。既定 10 秒、最長 60 秒で止まる
// INV SPEED <km/h>      位置に合わせて走る（向きは DIR。0 で減速して止まる）
// INV GOTO <mm> [FWD|REV] [周]  その位置まで運んで止める。向きを省略すると近いほう
// INV GOTO <mm> BACK <n>  その位置と今の位置の間を n 往復する
// INV PLACE <mm>        台車を置いた位置（先頭）を教える。センサーなしの MOVE と、台車のホールセンサーの両方が使う
// INV MOVE <mm> <km/h> <m> [n]  センサーなしで、その位置まで連れていく（直線だけ。n を付けると n 往復）
// INV CART <コマンド>    台車へ無線で送る（HALL ...・SIM ...）。返事は "CART ..." で届く。1 秒送り直しても届かなければ "CART ERR not delivered (...)"
// INV CAL               直流励磁で引き寄せた状態で実行し、THETA_OFFSET を決める
// INV SIM <0|1>         台車の模擬走行の値を受け付ける（試験用。1 のときは、インバーターをつながない）
// INV RELAY <NONE|番号>...  リレーで飛ばすまとまりを手で選ぶ（SD = Low のとき。SPEED・GOTO では自動）。2 つは必ず残す
// INV DIR <FWD|REV>     走る向き・回る向き（止めてから）
// INV STOP              m を 0 まで下げて待機（全脚 50 %）
// INV DISABLE           m を 0 まで下げてから SD = Low
// INV ESTOP             すぐに SD = Low、FAULT へ
// INV RESET             FAULT の解除（OFF へ）
// INV SET <名前> <値> / GET [名前] / DEFAULTS / SAVE   パラメータ（params.h）
// INV BEAT [0]          操作する側が動いている合図（返事なし）。1 回でも送ると見張りを始め、出力中に LINK_TIMEOUT 途切れたら
//                       減速して SD = Low にする。0 で見張りをやめる。送らない相手（モニターなど）には関係しない
//                       LOST は、通信用の S3 が「相手が切れた」と伝えるもの。すぐ途切れたとみなす
//                       合図が届いている間、もう片方（USB と、通信用の S3 への線）からは、止める・見る命令しか受けない
// INV STATUS            状態と、割り込みの処理時間・抜け（前回の STATUS から）
// INV SENS              台車のセンサー（ホール・IMU）の今の値。走行中も、どちらの側からも聞ける
// INV REC [...]         1 ms ごとの記録を読む（rec.cpp の先頭）
// INV PROBE             出力ピンを内部で読み戻して周波数・振幅・位相を測る
// INV CRASH             前回のリセット前に、異常で止めたかどうか
// INV TEST ESTOP|OC|SDLOW|HANG|PANIC   止める仕組みの確認（HANG と PANIC は再起動する）
// INV TEST INA <mV> <V>   3 秒間、INA226 の代わりにこの値を使う（シャントの電圧と母線の電圧。計算の確認用）
#include "inverter.h"
#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_task_wdt.h>
#include <esp_cpu.h>
#include <math.h>
#include "course.h"
#include "ina.h"
#include "motion.h"
#include "openloop.h"
#include "params.h"
#include "pwm3.h"
#include "pwm_probe.h"
#include "radio.h"
#include "rec.h"
#include "sections.h"
#include "console.h"
#include "../common/status_led.h"

namespace inv {

// 制御の計算（control）は優先度の高いタスクで 1 ms ごと、コマンドと表示（handleLine・service）は loop() で動く。
// 下の状態は両方が触るので、mtx で守る。文字列づくりは数 ms かかるので、mtx の外でする
static SemaphoreHandle_t mtx;
struct Lock {
  Lock() { xSemaphoreTakeRecursive(mtx, portMAX_DELAY); }
  ~Lock() { xSemaphoreGiveRecursive(mtx); }
};
static volatile bool reportReq = false;
static void report() { reportReq = true; }  // 表示は loop() がする

// 通知（EVT ...）。2 つのタスクが同時にシリアルへ書くと片方が捨てられるので、順番待ちに入れて loop() が書く
struct Event {
  char text[64];
};
static QueueHandle_t events;
static void event(const char *fmt, ...) {
  Event e;
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(e.text, sizeof(e.text), fmt, ap);
  va_end(ap);
  xQueueSend(events, &e, 0);
}

static const float F_MIN = 1, F_MAX = 1500;
static const float M_STOP_PER_S = 2;   // 止めるときに m を下げる速さ。パラメータで遅くできないようにする
static const uint32_t PRECHARGE_MS = 10;
static const float DC_M_MAX = 0.3f, DC_SLEW_DEG_S = 90, DC_SEC_DEF = 10, DC_SEC_MAX = 60;
static const uint32_t USB_LOST_MS = 50;   // USB の判定の一瞬の揺れでは止めない

enum State { S_OFF, S_PRECHARGE, S_IDLE, S_RUN, S_DC, S_SYNC, S_GOTO, S_MOVE, S_STOPPING, S_RAMPDOWN, S_FAULT };
static const char *NAMES[] = {"OFF", "PRECHARGE", "IDLE", "RUN", "DC", "SYNC", "GOTO", "MOVE", "STOPPING", "RAMPDOWN", "FAULT"};
static State state = S_OFF, afterRamp = S_IDLE;
static const char *fault = "NONE";
static float fCur = 0, fTgt = 0, mCur = 0, mTgt = 0;
static float fRamp = 0;     // この運転での周波数の変化率 [Hz/s]
static float dcDeg = 0, dcTgt = 0;
static uint32_t prechargeAt = 0, dcUntil = 0;
static bool rev = false;
static bool manual = false;   // リレーを手で選んだ
static bool simOn = false;    // 模擬走行の値を受け付ける
static uint32_t offAt = 0;    // SD = Low にした時刻
enum Switch : uint8_t { SW_READY, SW_DECAY, SW_MOVE, SW_CHARGE };  // 電流を切ってリレーを切り替える手順
static Switch sw = SW_READY;
static uint32_t swAt = 0, swWait = 0;
static uint32_t loopMax = 0;  // 制御の計算の間隔の最大 [µs]（STATUS で 0 に戻る）
static uint32_t ctrlSum = 0, ctrlN = 0, ctrlMax = 0;  // 制御の計算にかかった時間 [CPU サイクル]（STATUS で 0 に戻る）
static uint32_t ctrlLast = 0; // 前の回の計算時間 [µs]。記録に入れる
static uint32_t estopAt = 0;  // 非常停止スイッチが、最後に押されて戻された時刻。0 = 起動してからまだ
static uint32_t lateN = 0;    // 台車の下のまとまりを、まだ飛ばしているかもしれなかった回数（1 ms ごとに数える。STATUS で 0 に戻る）
static uint32_t jumps0 = 0;   // 走り始めたときの、位置が飛んだ回数
static bool ready = false;
static bool beatOn = false, beatLost = false;  // 合図を見張っているか、途切れて止めたか（次の合図で戻る）
static uint32_t beatAt = 0;   // 最後の合図の時刻
static bool beatWire = false;  // 合図が、USB ではなく通信用の S3 への線から届いている
static int backLegs = 0;      // GOTO の往復の残り（片道の数）
static double backTo = 0;     // 次に向かう位置
static bool moveHold = false; // MOVE で着いたら、しばらく保持する（途中で止めたときはしない）
static float holdMs = 0;     // MOVE の後、保持している時間

static float IRAM_ATTR mLimit(float f) { return fminf(prm::M_ABS, motion::zLimit(f)); }
static bool IRAM_ATTR beatStale() { return beatOn && millis() - beatAt > prm::LINK_TIMEOUT; }
static bool IRAM_ATTR synced() { return state == S_SYNC || state == S_GOTO || state == S_STOPPING; }

static float IRAM_ATTR toward(float v, float target, float step) {
  return v < target ? fminf(v + step, target) : fmaxf(v - step, target);
}

static uint32_t IRAM_ATTR phase(float deg) {
  float t = deg * (1 / 360.0f);
  return (uint32_t)(int64_t)((t - floorf(t)) * 4294967296.0f);
}

static int32_t IRAM_ATTR stepOf(float f) { return (int32_t)(f * (4294967296.0f / pwm3::CARRIER_HZ)); }
static int32_t IRAM_ATTR q15(float m) { return (int32_t)lroundf(m * 32768); }
static void IRAM_ATTR output(float f) { pwm3::setWave(stepOf(rev ? -f : f), q15(mCur)); }

// マイコンのチップの温度 [℃]。画面に出すだけ。地上は自分で測り、通信用は線で送ってくる（台車の分は INV SENS）
static float chipC = 0, bridgeC = 0;
static uint32_t bridgeAt = 0;
void bridgeChip(float c) { bridgeC = c, bridgeAt = millis(); }
static void readChip() {
  static uint32_t at = 0;
  if (chipC && millis() - at < 1000) return;
  at = millis();
  float t = temperatureRead();
  if (!isnan(t)) chipC = t;
}

static void printReport() {
  for (Event e; xQueueReceive(events, &e, 0);) out.println(e.text);
  if (!reportReq) return;
  xSemaphoreTakeRecursive(mtx, portMAX_DELAY);
  reportReq = false;
  pwm3::IsrStats p = pwm3::takeStats();
  radio::Cart c = radio::cart();
  radio::Link lk = radio::takeLink();
  ina::Bus bs = ina::take();
  State st = state;
  const char *fl = fault;
  double f = fCur, ft = fTgt, m = mCur, mt = mTgt, vr = synced() ? motion::vRef() : 0;
  double xt = state == S_GOTO ? motion::target() : 0;
  uint32_t th = pwm3::theta(), late = lateN, lm = loopMax;
  bool rv = rev, so = simOn, sd = pwm3::sdHigh();
  uint16_t rel = sections::skipped();
  int link = !beatOn ? 0 : beatStale() ? 2 : 1;
  bool est = openloop::known(), line = course::straight();
  double xe = openloop::x();
  int legs = state == S_MOVE ? openloop::legs() : state == S_GOTO ? backLegs + 1 : 0;
  if (state == S_MOVE) vr = openloop::v();
  uint32_t cs = ctrlN ? ctrlSum / ctrlN : 0, cm = ctrlMax, ea = estopAt;
  lateN = loopMax = ctrlSum = ctrlN = ctrlMax = 0;
  xSemaphoreGiveRecursive(mtx);

  double lap = line ? 0 : floor(c.x / prm::L_TRACK_MM);
  static char buf[960];
  int n = snprintf(
      buf, sizeof(buf),
      "OK INV state=%s f=%.3f ftgt=%.3f m=%.4f mtgt=%.3f mlim=%.4f theta=%.1f dir=%s sd=%d estop=%d fault=%s "
      "pos=%d x=%.2f lap=%.0f v=%.3f vref=%.3f xtgt=%.1f age_ms=%.1f sim=%d relay=%03X relay_late=%lu ctrl_max_ms=%.1f ctrl_us=%lu ctrl_max_us=%lu "
      "est=%d xest=%.1f legs=%d xlo=%.1f xhi=%.1f link=%d isr_n=%lu isr_miss=%lu isr_avg_us=%.2f isr_max_us=%.2f isr_gap_max_us=%.2f sens_ms=%.0f estop_s=%.0f "
      "rssi=%.1f gap_ms=%.1f chip_c=%.1f bridge_c=%.1f ina=%d ibus=%.3f ibus_max=%.3f vbus=%.2f pbus=%.2f\n",
      NAMES[st], f, ft, m, mt, mLimit(f), th * (360.0 / 4294967296.0), rv ? "REV" : "FWD", sd, pwm3::estopPressed(), fl,
      c.valid, c.x - lap * prm::L_TRACK_MM, lap, c.v, vr, xt, fmin(c.ageUs / 1000.0, 99999), so, rel, (unsigned long)late,
      lm / 1000.0, (unsigned long)(cs / 240), (unsigned long)(cm / 240), est, xe, legs, line ? course::lo() : 0, line ? course::hi() : 0, link, (unsigned long)p.count, (unsigned long)p.missed, p.execAvg / 240.0, p.execMax / 240.0, p.periodMax / 240.0, radio::sensorsAgeMs(), ea ? (millis() - ea) / 1000.0 : -1,
      lk.rssi, lk.gapMs, chipC, millis() - bridgeAt < 3000 ? bridgeC : 0, bs.ok, bs.i, bs.iMax, bs.v, bs.p);
  out.write((const uint8_t *)buf, n < (int)sizeof(buf) ? n : sizeof(buf) - 1);
}

static void toStop(State next) {
  pwm3::hardStop();
  offAt = millis();
  sw = SW_READY;
  state = next;
  fCur = fTgt = mCur = mTgt = 0;
}

static void rampDown(State next) {
  if (state == S_MOVE) {  // 磁界を止めて、そのまま振幅を下げる
    if (openloop::v() != 0) openloop::forget();
    fCur = 0;
  }
  mTgt = 0;
  afterRamp = next;
  state = S_RAMPDOWN;
}

static void brake(State next) {  // 位置に合わせた運転を、減速して止める
  motion::stop();
  afterRamp = next;
  state = S_STOPPING;
}

static void trip(const char *why) {  // すぐに SD = Low。RESET するまで動かせない
  if (state != S_OFF && state != S_IDLE) openloop::forget();  // 惰性で動いたかもしれない
  toStop(S_FAULT);
  manual = false;  // リレーは T_DECAY の後に全部 OFF
  fault = why;
  rec::fault(why);
  event("EVT INV FAULT %s", why);
  report();
}

// 台車の位置を使ってよいか。だめなら理由を返す
static const char *IRAM_ATTR cartProblem(const radio::Cart &c) {
  if (c.ageUs > prm::RADIO_TIMEOUT * 1000) return "RADIO";
  if (!c.valid) return "POS";
  if (c.sim != simOn) return "SIM";  // 模擬の値で本物を動かさない。その逆も
  if (c.jumps != jumps0) return "POSJUMP";
  return nullptr;
}

// 台車の位置に合わせてリレーを切り替える。出力してよければ true
static bool IRAM_ATTR sectionsReady(const radio::Cart &c) {
  if (!prm::RELAY) return true;
  uint16_t want = sections::wanted(c.x, c.v);
  if (sw == SW_READY) {
    if (sections::late(c.x)) lateN++;
    if (want == sections::skipped()) return true;
    if (fabsf(c.v) >= prm::V_HOTSWITCH) {  // 流したまま切り替える。いつも 2 つ以上を使っているので、電流は途切れない
      sections::toward(want);
      return true;
    }
    pwm3::hardStop();  // 遅いときは、電流を切ってから切り替える
    sw = SW_DECAY;
    swWait = (uint32_t)ceil(prm::T_DECAY);
  } else {
    if (millis() - swAt <= swWait) return false;
    if (sw == SW_DECAY) {
      swWait = (uint32_t)ceilf(fmaxf(prm::T_RELAY_ON_MAX, prm::T_RELAY_OFF_MAX)) + 1;
      sections::set(want);
      sw = SW_MOVE;
    } else if (sw == SW_MOVE) {
      if (!pwm3::enableLow()) return false;  // 非常停止・過電流。次の poll() が FAULT にする
      swWait = PRECHARGE_MS;                 // 止めている間に減ったブートストラップを充電し直す
      sw = SW_CHARGE;
    } else {
      if (!pwm3::startSine()) return false;
      sw = SW_READY;
      return true;
    }
  }
  swAt = millis();
  return false;
}

static radio::Cart used;      // 今の回の制御で使った、台車の値。記録に使い回す
static bool usedNow = false;

// 位置に合わせた運転の 1 回分
static void IRAM_ATTR syncStep(float dt) {
  const uint32_t t0 = micros();
  radio::Cart c = used = radio::cart();
  usedNow = true;
  if (const char *why = cartProblem(c)) return trip(why);
  if (!sectionsReady(c)) {
    mCur = 0;
    return;
  }
  float m = 0;
  motion::Result res = motion::step(dt, c.x, c.v, m);
  switch (res) {
    case motion::STALL: return trip("STALL");
    case motion::WRONG_WAY: return trip("WRONGWAY");
    case motion::OVERSPEED: return trip("OVERSPEED");
    case motion::OFF_RAIL: return trip("END");
    default: break;
  }
  mCur = m;
  fCur = motion::freq(c.v);
  // ここまでの計算の間にも台車は進む（30 km/h・0.1 ms で電気角 4°）ので、その分を足す
  pwm3::setVector(phase(motion::electricalDeg(c.x + c.v * (micros() - t0) * 1e-3f, c.v)), stepOf(fCur), q15(m));
  if (res == motion::ARRIVED && backLegs > 0) {  // 往復：次の端へ
    double here = motion::target();
    backLegs--;
    motion::setTarget(backTo);
    backTo = here;
  } else if (res == motion::RAIL_END) {
    event("EVT INV END x=%.1f", c.x);
    brake(S_OFF);
  } else if (res == motion::ARRIVED) {
    event("EVT INV ARRIVED err_mm=%.2f", c.x - motion::target());
  } else if (res == motion::HOLD_END) {
    toStop(S_OFF);  // 保持の電流でコイルが熱くなるので、あとは摩擦で止めておく
    event("EVT INV HOLD END");
    report();
  } else if (res == motion::STOPPED) {
    if (afterRamp == S_OFF) {
      toStop(S_OFF);
    } else {
      fCur = mCur = 0;
      pwm3::setWave(0, 0);
      state = S_IDLE;
    }
    report();
  }
}

// センサーなしの運転の 1 回分。止まってから HOLD_TIMEOUT の間は、そのまま引き寄せておく
static void IRAM_ATTR moveStep(float dt) {
  radio::Cart c = {};
  c.x = openloop::x();
  c.v = openloop::v();
  bool out = sectionsReady(c);  // リレーの切り替え中は出力が切れる。台車は惰性で進むので、位置の計算は続ける
  float top = fminf(mTgt, mLimit(fabsf(fCur)));
  mCur = out ? toward(mCur, top, prm::RAMP_M_PER_S * dt) : 0;
  mCur = fminf(mCur, top);
  if (holdMs > 0) {
    if ((holdMs -= dt * 1000) <= 0) {
      rampDown(S_OFF);
      event("EVT INV HOLD END");
    }
  } else if (openloop::step(dt, mCur >= top) == openloop::DONE) {
    event("EVT INV MOVED x=%.1f", openloop::x());
    if (moveHold) holdMs = fmaxf(prm::HOLD_TIMEOUT, 1);
    else rampDown(afterRamp);
  }
  fCur = motion::freq(openloop::v());
  // 釣り合うのは、出力の電気角 = 台車の電気角のとき。推力が最大の角度（THETA_OFFSET）より 90° 手前
  if (out) pwm3::setVector(phase(motion::electricalDeg(openloop::x(), 0) - 90), stepOf(fCur), q15(mCur));
}

// 模擬走行の台車へ、今の出力を 5 ms ごとに（接点が変わったらすぐ）伝える
static void IRAM_ATTR feedSim() {
  static uint32_t last = 0;
  static uint16_t lastSec = 0;
  uint16_t sec = sections::guess();
  if (!simOn || (millis() - last < 5 && sec == lastSec)) return;
  bool on = pwm3::sdHigh();
  if (!radio::sendSim(pwm3::theta(), synced() || state == S_MOVE || !rev ? fCur : -fCur, on ? mCur : 0, on, sec, prm::VDC)) return;  // 送れなかったら、次の回にすぐ送り直す
  last = millis();
  lastSec = sec;
}

static void stopMove(State next) {  // 磁界を減速して止め、少し待って揺れが収まってから切る
  if (holdMs > 0) return rampDown(next);
  openloop::stop();
  moveHold = false;
  afterRamp = next;
}

// 「止めてから SD = Low」。FAULT は RESET でだけ解除する
static void disable() {
  if (synced()) {
    brake(S_OFF);
  } else if (state == S_MOVE) {
    stopMove(S_OFF);
  } else if (state == S_RUN || state == S_DC || state == S_RAMPDOWN) {
    rampDown(S_OFF);
  } else if (state != S_FAULT) {
    toStop(S_OFF);
    fault = "NONE";
  }
}

// もう、止めて SD = Low にする途中か
static bool IRAM_ATTR stoppingToOff() {
  return afterRamp == S_OFF && (state == S_STOPPING || state == S_RAMPDOWN || (state == S_MOVE && !moveHold));
}

// 今の 1 ms を記録に残す（rec.h）。制御の計算の後に呼ぶ
static void IRAM_ATTR record() {
  bool on = state != S_OFF && state != S_FAULT;
  if (!rec::recording(on)) return;
  radio::Cart c = usedNow ? used : radio::cart();
  usedNow = false;
  auto s16 = [](float v) { return (int16_t)lroundf(fmaxf(-32767, fminf(32767, v))); };
  bool sy = synced(), mv = state == S_MOVE;
  rec::Fast f;
  f.t_us = micros();
  f.x = (float)c.x;
  f.aux = mv ? openloop::x() : state == S_GOTO ? (float)motion::target() : 0;
  f.v = s16(c.v * 1000);
  f.vref = s16((sy ? motion::vRef() : mv ? openloop::v() : 0) * 1000);
  f.m = s16(mCur * 32768);
  f.mlim = s16(mLimit(fabsf(fCur)) * 32768);
  f.f = s16(fCur * 10);
  f.theta = pwm3::theta() >> 16;
  f.age = c.ageUs < 655350 ? c.ageUs / 10 : 65535;
  f.ctrl = ctrlLast < 65535 ? ctrlLast : 65535;
  f.relay = sections::skipped();
  f.state = state;
  f.flags = (c.valid ? rec::VALID : 0) | (c.sim ? rec::SIM : 0) | (pwm3::sdHigh() ? rec::SD : 0) | (rev ? rec::REV : 0) | (sy ? rec::SYNCED : 0);
  rec::add(f);
  static uint32_t seen = 0;
  if (uint32_t n = radio::sensorsCount(); n != seen) {
    seen = n;
    proto::Sensors p;
    radio::sensors(p);
    rec::Slow w;
    w.t_us = f.t_us;
    memcpy(w.hall, p.hall_mv, sizeof(w.hall));
    w.amp = p.hall_amp;
    memcpy(w.acc, p.acc_mg, sizeof(w.acc));
    w.rate = p.rate;
    w.temp = p.temp_10;
    w.flags = p.flags;
    rec::add(w);
  }
}

static void control();
static void IRAM_ATTR controlTask(void *) {
  esp_task_wdt_add(nullptr);
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    vTaskDelayUntil(&wake, 1);  // 1 tick = 1 ms
    esp_task_wdt_reset();
    Lock l;
    uint32_t t0 = esp_cpu_get_cycle_count();
    control();
    record();
    uint32_t t = esp_cpu_get_cycle_count() - t0;
    ctrlLast = t / 240;
    ctrlSum += t;
    ctrlN++;
    if (t > ctrlMax) ctrlMax = t;
  }
}

void begin() {
  mtx = xSemaphoreCreateRecursiveMutex();
  events = xQueueCreate(8, sizeof(Event));
  sections::begin();
  ready = pwm3::begin();
  Serial.printf("[ground] pwm3 %s: U/V/W=GPIO%d/%d/%d SD=GPIO%d ESTOP=GPIO%d\n", ready ? "ready" : "FAILED",
                pwm3::PIN_U, pwm3::PIN_V, pwm3::PIN_W, pwm3::PIN_SD, pwm3::PIN_ESTOP);
}

// setup() の最後に呼ぶ。PWM の割り込みと同じコア 1 で、loop()（優先度 1）より優先する
void startControl() { xTaskCreatePinnedToCore(controlTask, "control", 6144, nullptr, 5, nullptr, 1); }

// 基板の RGB LED。表示だけなので、状態は mtx を取らずに読む（制御のタスクを待たせない）
static void showLed() {
  static uint32_t at = 0;
  if (millis() - at < 50) return;
  at = millis();
  if (state == S_FAULT) return led::show(led::RED, led::FAST);
  if (pwm3::sdHigh()) return led::show(led::YELLOW);  // コイルに電流を流せる状態
  if (!ready || pwm3::estopPressed()) return led::show(led::RED);
  if (simOn) return led::show(led::PURPLE);
  if (radio::cart().ageUs > 500000) return led::show(led::BLUE, led::SLOW);
  led::show(beatOn && !beatStale() ? led::CYAN : led::GREEN);
}

void service() {
  pwm3::kick(pwm3::BEAT_LOOP);
  probe::poll();
  readChip();
  printReport();
  showLed();
}

static void IRAM_ATTR control() {
  pwm3::kick(pwm3::BEAT_CONTROL);

  static uint32_t lastUs = micros(), usbOkMs = 0;
  uint32_t nowUs = micros();
  feedSim();
  float dt = (nowUs - lastUs) * 1e-6f;
  if (nowUs - lastUs > loopMax) loopMax = nowUs - lastUs;
  lastUs = nowUs;

  // 非常停止スイッチを人が押して戻した時刻。押した時間が 20 ms より短いもの（INV TEST ESTOP、接点の跳ね）は数えない
  static uint32_t pressMs = 0;
  if (pwm3::estopPressed()) {
    if (!pressMs) pressMs = millis() | 1;
  } else if (pressMs) {
    if (millis() - pressMs >= 20) estopAt = millis() | 1;
    pressMs = 0;
  }

  bool on = state != S_OFF && state != S_FAULT;
  if (on && (pwm3::estopPressed() || pwm3::ocActive())) pwm3::hardStop();  // 割り込みを逃しても、出ている間は必ず止める
  if (on && (pwm3::trip() != pwm3::TRIP_NONE || pwm3::estopPressed() || pwm3::ocActive())) {
    pwm3::Trip t = pwm3::trip();
    return trip(t == pwm3::TRIP_LOOP ? "LOOP" : t == pwm3::TRIP_OC || (t == pwm3::TRIP_NONE && pwm3::ocActive()) ? "OC" : "ESTOP");
  }
  if (on && pwm3::sdHeldLow()) return trip("SDLOW");  // 外の保護回路が SD を引いている
  if (!on && !manual && sections::skipped() && millis() - offAt > prm::T_DECAY + 1) sections::set(0);
  // USB が抜けた・COM ポートが閉じられた（アプリの終了など）
  // 通信用の S3 を通して操作しているときは、USB は関係ない（合図の途切れで止める）
  if (Serial.isConnected() || (beatOn && beatWire)) usbOkMs = millis();
  if (millis() - usbOkMs > USB_LOST_MS) beatOn = beatLost = false;  // 次につなぐ相手は、合図を送らないかもしれない
  if (on && millis() - usbOkMs > USB_LOST_MS && !(state == S_RAMPDOWN && afterRamp == S_OFF)) {
    rec::fault("USB");
    fault = "USB";  // 次につないだときに分かるように残す
    // 走っている台車には、m → 0 ではなくすぐ SD = Low にする（m = 0 はコイルの短絡と同じで、逆起電力の電流が流れる）
    if (state == S_PRECHARGE || synced()) toStop(S_OFF);
    else rampDown(S_OFF);
  }

  // 操作アプリの合図が途切れた（画面が固まった、無線が切れたなど）。地上と台車は動いているので、流さずに減速して止める
  if (on && !beatLost && beatStale()) {
    beatLost = true;
    if (!stoppingToOff()) {
      disable();
      rec::fault("LINK");
      fault = "LINK";  // 次に合図が戻ったときに分かるように残す。FAULT ではないので、RESET はいらない
      event("EVT INV LINK LOST");
      report();
    }
  }

  if (state == S_PRECHARGE) {
    if (millis() - prechargeAt < PRECHARGE_MS) return;
    if (pwm3::startSine()) state = S_IDLE;
    return;
  }
  if (synced()) return syncStep(fminf(dt, 0.02f));
  if (state == S_MOVE) return moveStep(fminf(dt, 0.02f));
  if (state == S_RAMPDOWN) {
    mCur = toward(mCur, 0, M_STOP_PER_S * dt);
  } else if (state == S_RUN) {
    // 上げるときは f を先に、下げるときは m を先に。どの瞬間も m ≤ mLimit(f) になる。
    // m を 0 のまま f だけ上げきると台車がついてこないので、制限の内側では f と m を同時に動かす
    float fNext = toward(fCur, fTgt, fRamp * dt), ms = prm::RAMP_M_PER_S * dt;
    if (fNext < fCur) {
      mCur = toward(mCur, fminf(mTgt, mLimit(fTgt)), ms);
      if (mCur <= mLimit(fNext)) fCur = fNext;
    } else {
      fCur = fNext;
      mCur = toward(mCur, fminf(mTgt, mLimit(fCur)), ms);
    }
    mCur = fminf(mCur, mLimit(fCur));
  } else if (state == S_DC) {
    float d = remainderf(dcTgt - dcDeg, 360);
    dcDeg += toward(0, d, DC_SLEW_DEG_S * dt);
    pwm3::setTheta(phase(dcDeg));
    mCur = fminf(toward(mCur, fminf(mTgt, mLimit(0)), prm::RAMP_M_PER_S * dt), mLimit(0));
    if ((int32_t)(millis() - dcUntil) >= 0) {
      event("EVT INV DC TIMEOUT");
      rampDown(S_IDLE);
    }
  } else {
    return;
  }
  output(fCur);
  if (state == S_RAMPDOWN && mCur <= 0) {
    if (afterRamp == S_OFF) {
      toStop(S_OFF);
    } else {
      fCur = fTgt = 0;
      pwm3::setWave(0, 0);
      state = S_IDLE;
    }
    report();
  }
}

static void err(const char *msg) { out.printf("ERR INV %s\n", msg); }

static void errRange(const char *what, double lo, double hi) {
  out.printf("ERR INV %s out of range %g-%g\n", what, lo, hi);
}

static void test(const char *what) {
  bool oc = !strcmp(what, "OC");
  if (oc || !strcmp(what, "ESTOP")) {
    // 非常停止・過電流のピンを内側から Low に引く（オープンドレインなので、スイッチがつながっていてもぶつからない）
    gpio_num_t p = (gpio_num_t)(oc ? pwm3::PIN_OC : pwm3::PIN_ESTOP);
    bool was = pwm3::sdHigh();
    gpio_set_level(p, 1);
    gpio_set_direction(p, GPIO_MODE_INPUT_OUTPUT_OD);
    uint32_t t0 = esp_cpu_get_cycle_count();
    gpio_set_level(p, 0);
    delayMicroseconds(200);
    uint32_t dt = pwm3::tripCycle() - t0;
    bool now = pwm3::sdHigh();
    gpio_set_level(p, 1);
    gpio_set_direction(p, GPIO_MODE_INPUT);
    if (pwm3::trip() == (oc ? pwm3::TRIP_OC : pwm3::TRIP_ESTOP))
      out.printf("OK INV TEST %s sd %d->%d in %.2f us\n", what, was, now, dt / 240.0);
    else
      err("interrupt did not fire");
  } else if (!strcmp(what, "SDLOW")) {
    pwm3::dropSd();  // 外の保護回路に引かれたときと同じ形にする：出しているつもりなのに、線は Low
    out.println("OK INV TEST SDLOW");
  } else if (!strcmp(what, "HANG")) {
    out.println("OK INV TEST HANG");
    delay(20);
    for (;;) {
    }  // 100 ms で割り込みが SD = Low、500 ms でウォッチドッグが再起動
  } else if (!strcmp(what, "PANIC")) {
    out.println("OK INV TEST PANIC");
    delay(20);
    abort();
  } else {
    err("usage: INV TEST ESTOP|OC|SDLOW|HANG|PANIC|INA");
  }
}

// SPEED・GOTO を始めてよいか。だめなら理由を表示する
static bool canSync() {
  if (state != S_IDLE && !synced()) return err("not ready (enable / stop first)"), false;
  double poles = prm::L_TRACK_MM / (2 * prm::TAU_MM);
  if (course::straight()) {
    if (course::hi() - course::lo() < 10) return err("rail too short (L_RAIL_MM)"), false;
  } else if (fabs(poles - round(poles)) > 1e-3) return err("L_TRACK_MM must be a multiple of 2*TAU_MM"), false;
  if (!synced()) jumps0 = radio::cart().jumps;
  if (prm::RELAY && sections::vMax() < 0.1) return err("RELAY needs N_SEC 3-5, each longer than the cart"), false;
  const char *why = cartProblem(radio::cart());
  if (!why && !synced()) why = radio::textProblem();  // 台車が古い「置いた位置」のまま走り出さないように
  if (why) {
    out.printf("ERR INV cart not ready (%s)\n", why);
    return false;
  }
  return true;
}

static void startSync(State s) {
  if (!synced()) {
    motion::start(radio::cart().v);
    sections::forget();
    if (!prm::RELAY) sections::set(0);
  }
  manual = false;
  openloop::forget();
  backLegs = 0;
  mTgt = fTgt = 0;
  state = s;
}

static void go(const char *args) {
  double mm, laps = 0;
  char way[8] = "";
  int n = sscanf(args, "%lf %7s %lf", &mm, way, &laps);
  int dir = !strcmp(way, "FWD") ? 1 : !strcmp(way, "REV") ? -1 : 0;
  bool back = !strcmp(way, "BACK"), line = course::straight();
  if (n < 1 || (n > 1 && !dir && !back) || (back && n < 3)) return err("usage: INV GOTO <mm> [FWD|REV] [laps] | BACK <n>");
  if (line && dir) return err("no direction on a straight rail");
  if (line && !(mm >= course::lo() - 0.05 && mm <= course::hi() + 0.05)) return errRange("mm", course::lo(), course::hi());
  if (!line && !(mm >= 0 && mm < prm::L_TRACK_MM)) return errRange("mm", 0, prm::L_TRACK_MM);
  if (!(laps >= 0 && laps <= 100)) return errRange("laps", 0, 100);
  if (!canSync()) return;
  double x = radio::cart().x, d = line ? mm - x : remainder(mm - x, prm::L_TRACK_MM);  // 円では近いほう
  if (dir > 0 && d < -prm::POS_TOL) d += prm::L_TRACK_MM;
  if (dir < 0 && d > prm::POS_TOL) d -= prm::L_TRACK_MM;
  startSync(S_GOTO);
  if (back && laps >= 1) {
    backLegs = 2 * (int)laps - 1;
    backTo = line ? fmin(fmax(x, course::lo()), course::hi()) : x;
  }
  motion::setTarget(x + d + dir * floor(laps) * prm::L_TRACK_MM);
  report();
}

static void move(const char *args) {
  double mm, kmh, m, n = 0;
  if (sscanf(args, "%lf %lf %lf %lf", &mm, &kmh, &m, &n) < 3) return err("usage: INV MOVE <mm> <km/h> <m> [n]");
  if (!course::straight()) return err("straight rail only (COURSE)");
  double lo = course::lo(true), hi = course::hi(true);
  if (hi - lo < 10) return err("rail too short (L_RAIL_MM)");
  if (!openloop::known()) return err("place the cart first (INV PLACE)");
  if (!(mm >= lo - 0.05 && mm <= hi + 0.05)) return errRange("mm", lo, hi);
  if (!(kmh >= 0.1 && kmh <= prm::V_MAX * 3.6 + 1e-4)) return errRange("km/h", 0.1, prm::V_MAX * 3.6);
  if (!(m > 0 && m <= prm::M_ABS + 1e-6)) return errRange("m", 0, prm::M_ABS);
  if (!(n >= 0 && n <= 100)) return errRange("n", 0, 100);
  if (state != S_IDLE) return err("not ready (enable / stop first)");
  if (prm::RELAY && sections::vMax() < 0.1) return err("RELAY needs N_SEC 3-5, each longer than the cart");
  manual = false;
  sections::forget();
  if (!prm::RELAY) sections::set(0);
  afterRamp = S_OFF;
  moveHold = true;
  holdMs = fCur = mCur = 0;
  mTgt = m;
  openloop::start(mm, kmh / 3.6, n >= 1 ? 2 * (int)n : 1);
  state = S_MOVE;
  report();
}

// 置いた位置を教える。台車のホールセンサーにも送る
static void place(const char *args) {
  double mm, lo = course::straight() ? prm::L_CART_MM : 0, hi = course::straight() ? prm::L_RAIL_MM : prm::L_TRACK_MM;
  if (sscanf(args, "%lf", &mm) != 1) return err("usage: INV PLACE <mm>");
  if (!(mm >= lo && mm <= hi)) return errRange("mm", lo, hi);
  if (state != S_OFF && state != S_IDLE && state != S_FAULT) return err("stop first");
  openloop::place(mm);
  char t[32];
  snprintf(t, sizeof(t), "PLACE %.1f", mm);
  radio::sendText(t);  // 台車がいなくても、センサーなしなら使える
  report();
}

// 操作できるのは、USB と線のどちらか片方だけ。止める・見る命令は、どちらからでも受ける
static bool allowed(const char *sub, bool wire) {
  for (const char *s : {"", "STATUS", "STOP", "DISABLE", "ESTOP", "CRASH"})
    if (!strcmp(sub, s)) return true;
  bool on = state != S_OFF && state != S_FAULT, beat = !strcmp(sub, "BEAT");  // BEAT 0・LOST も含む
  if (beatOn && beatWire != wire) {
    if (on || !beatStale()) {
      if (!beat) err("operated from the other side");  // 合図は 0.1 秒ごとに来るので、返事をしない
      return false;
    }
    beatOn = beatLost = false;  // 前の相手はもういない。止まっているので、交代する
  }
  // 線では、相手がいなくなったことが合図でしか分からない。合図なしでは動かさない
  if (wire && !beat && (!beatOn || beatStale())) return err("no beat from the app"), false;
  return true;
}

static bool command(const char *line, const char *sub, const char *arg, bool wire) {
  if (!strcmp(sub, "SENS")) return radio::printSensors(), true;  // 見るだけで、運転の状態には関係しない
  if (!strcmp(sub, "CHANNEL") && !arg[0]) return out.print("OK INV CHANNEL "), radio::printChannel(), true;
  Lock l;
  if (!allowed(sub, wire)) return true;

  if (!sub[0] || !strcmp(sub, "STATUS")) {
    report();
  } else if (!ready) {
    err("pwm init failed");
  } else if (!strcmp(sub, "BEAT")) {
    if (!strcmp(arg, "LOST")) {
      if (beatOn && beatWire == wire) beatAt = millis() - (uint32_t)prm::LINK_TIMEOUT - 1;
      return true;
    }
    beatOn = strcmp(arg, "0") != 0;
    beatWire = wire;
    beatAt = millis();
    beatLost = false;
  } else if (!strcmp(sub, "ENABLE")) {
    if (beatStale()) return err("no beat from the app"), true;
    if (state == S_FAULT) return err("fault (INV RESET first)"), true;
    if (state == S_OFF) {
      if (pwm3::estopPressed()) return err("estop pressed"), true;
      if (pwm3::ocActive()) return err("overcurrent signal is active"), true;
      // 充電中は全脚が下アーム ON = コイルの短絡。走っている台車だと、逆起電力で大きな電流が流れる
      radio::Cart c = radio::cart();
      if (c.valid && c.ageUs < 1000000 && fabs(c.v) > prm::V_HOTSWITCH) return err("cart is moving"), true;
      pwm3::hardStop();
      pwm3::clearTrip();
      if (!pwm3::enableLow()) return err("estop pressed"), true;
      fault = "NONE";
      fCur = fTgt = mCur = mTgt = 0;
      prechargeAt = millis();
      state = S_PRECHARGE;
    }
    report();
  } else if (!strcmp(sub, "RUN")) {
    double f, m, a = prm::RAMP_F_HZ_PER_S;
    if (sscanf(line + 3, "%*s %lf %lf %lf", &f, &m, &a) < 2) return err("usage: INV RUN <f_hz> <m> [hz_per_s]"), true;
    if (!(f >= F_MIN && f <= F_MAX)) return err("f out of range 1-1500"), true;
    if (!(m >= 0 && m <= prm::M_ABS + 1e-6)) return errRange("m", 0, prm::M_ABS), true;
    if (!(a >= 0.1 && a <= 100000)) return err("hz_per_s out of range 0.1-100000"), true;
    if (state != S_IDLE && state != S_RUN && state != S_DC) return err("not ready (enable first)"), true;
    if (state == S_DC) fCur = 0;  // 引き寄せた角度から回し始める
    if (!manual) sections::set(0);  // 台車の位置が分からないので、全部使う
    fTgt = f;
    mTgt = m;
    fRamp = a;
    openloop::forget();
    state = S_RUN;
    report();
  } else if (!strcmp(sub, "DC")) {
    double deg, m, sec = DC_SEC_DEF;
    if (sscanf(line + 3, "%*s %lf %lf %lf", &deg, &m, &sec) < 2) return err("usage: INV DC <deg> <m> [sec]"), true;
    if (!(fabs(deg) <= 3600)) return err("deg out of range"), true;
    double hi = fmin(DC_M_MAX, prm::M_ABS);
    if (!(m >= 0 && m <= hi + 1e-6)) return errRange("m", 0, hi), true;
    if (!(sec >= 1 && sec <= DC_SEC_MAX)) return errRange("sec", 1, DC_SEC_MAX), true;
    if (state != S_IDLE && state != S_DC) return err("not ready (enable / stop first)"), true;
    if (!manual) sections::set(0);
    dcTgt = deg;
    if (state == S_IDLE) dcDeg = deg;  // 最初は m = 0 なので、すぐその角度にしてよい
    dcUntil = millis() + (uint32_t)(sec * 1000);
    fCur = fTgt = 0;
    mTgt = m;
    openloop::forget();
    state = S_DC;
    report();
  } else if (!strcmp(sub, "SPEED")) {
    double kmh;
    if (sscanf(line + 3, "%*s %lf", &kmh) != 1) return err("usage: INV SPEED <km/h>"), true;
    if (!(kmh >= 0 && kmh <= prm::V_MAX * 3.6 + 1e-4)) return errRange("km/h", 0, prm::V_MAX * 3.6), true;
    if (!canSync()) return true;
    startSync(S_SYNC);
    motion::setSpeed(kmh / 3.6 * (rev ? -1 : 1));
    report();
  } else if (!strcmp(sub, "GOTO")) {
    go(strstr(line, "GOTO") + 4);
  } else if (!strcmp(sub, "MOVE")) {
    move(strstr(line, "MOVE") + 4);
  } else if (!strcmp(sub, "PLACE")) {
    place(strstr(line, "PLACE") + 5);
  } else if (!strcmp(sub, "CART")) {
    const char *t = strstr(line, "CART") + 4;
    while (*t == ' ') t++;
    if (synced()) return err("stop first"), true;
    if (!*t) return err("usage: INV CART <command>"), true;
    if (radio::sendText(t)) out.println("OK INV CART sent");
    else err("cart not connected");
  } else if (!strcmp(sub, "CAL")) {
    radio::Cart c = radio::cart();
    if (state != S_DC || fabs(remainder(dcTgt - dcDeg, 360.0)) > 0.1) return err("run INV DC first and wait"), true;
    if (c.ageUs > prm::RADIO_TIMEOUT * 1000 || !c.valid || c.sim != simOn) return err("cart not ready"), true;
    if (fabs(c.v) > 0.01) return err("cart still moving"), true;
    // 引き寄せが釣り合うのは、出力の電気角 = 台車の電気角のとき。推力が最大になるのは、そこから 90° 先
    double ofs = remainder(90 + dcDeg - c.x / (2 * prm::TAU_MM) * 360, 360.0);
    if (prm::set("THETA_OFFSET", ofs)) out.printf("OK INV CAL THETA_OFFSET=%.2f\n", ofs);
  } else if (!strcmp(sub, "RELAY")) {
    if (state != S_OFF) return err("disable first"), true;
    uint16_t m = 0;
    char buf[64];
    strlcpy(buf, strstr(line, "RELAY") + 5, sizeof(buf));
    int n = 0;
    for (char *t = strtok(buf, " "); t; t = strtok(nullptr, " "), n++) {
      int k = atoi(t);
      if (k >= 1 && k <= sections::MAX_SEC) m |= 1u << (k - 1);
      else if (strcmp(t, "NONE")) return err("usage: INV RELAY <NONE|1-5 ...>"), true;
    }
    if (n) {
      if (!sections::set(m)) return err("at least 2 sections must stay in use (N_SEC)"), true;  // 全部飛ばすと短絡する
      manual = m != 0;
    }
    report();
  } else if (!strcmp(sub, "SIM")) {
    if (state != S_OFF) return err("disable first"), true;
    simOn = !strcmp(arg, "1");
    report();
  } else if (!strcmp(sub, "DIR")) {
    if (state != S_OFF && state != S_IDLE) return err("stop first"), true;
    if (!strcmp(arg, "FWD")) rev = false;
    else if (!strcmp(arg, "REV")) rev = true;
    else return err("usage: INV DIR <FWD|REV>"), true;
    report();
  } else if (!strcmp(sub, "STOP")) {
    if (state == S_RUN || state == S_DC) rampDown(S_IDLE);
    if (synced()) brake(S_IDLE);
    if (state == S_MOVE) stopMove(S_IDLE);
    report();
  } else if (!strcmp(sub, "ESTOP")) {
    trip("CMD");  // 止まっていても、RESET するまで動かせないようにする
  } else if (!strcmp(sub, "RESET")) {
    if (pwm3::estopPressed()) return err("estop pressed"), true;
    if (pwm3::ocActive()) return err("overcurrent signal is active"), true;
    if (state == S_FAULT) {
      toStop(S_OFF);
      pwm3::clearTrip();
      fault = "NONE";
    }
    report();
  } else if (!strcmp(sub, "DISABLE")) {
    disable();
    report();
  } else if (!strcmp(sub, "SET") || !strcmp(sub, "DEFAULTS")) {
    if (state != S_OFF && state != S_IDLE && state != S_FAULT) return err("stop first"), true;
    double v;
    if (sub[0] == 'D') {
      prm::defaults();
      out.println("OK INV DEFAULTS");
    } else if (sscanf(line + 3, "%*s %*s %lf", &v) != 1) {
      err("usage: INV SET <name> <value>");
    } else if (!strcmp(arg, "CHANNEL") && !radio::usable(v)) {
      err("CHANNEL must be 0, 1, 6 or 11");
    } else if (!strcmp(arg, "CHANNEL") && state == S_IDLE) {
      err("disable first");
    } else if (!strcmp(arg, "CHANNEL") && !radio::tune((int)v)) {  // すぐ移る
      err("radio busy");
    } else if (prm::set(arg, v)) {
      prm::print(arg);
      out.printf("OK INV SET %s\n", arg);
    }
  } else if (!strcmp(sub, "CHANNEL")) {
    // 選んでいる間は台車とつながらないので、出力を切っているときだけ
    if (state != S_OFF && state != S_FAULT) return err("disable first"), true;
    if (strcmp(arg, "FIND")) return err("usage: INV CHANNEL [FIND]"), true;
    if (radio::tune(0)) out.println("OK INV CHANNEL FIND");
    else err("radio busy");
  } else if (!strcmp(sub, "SAVE")) {
    // フラッシュに書く間は PWM の割り込みが止まるので、SD = Low のときだけ
    if (state != S_OFF && state != S_FAULT) return err("disable first"), true;
    if (prm::save()) out.println("OK INV SAVE");
    else err("save failed");
  } else if (!strcmp(sub, "PROBE")) {
    if (!probe::start(rev ? -fCur : fCur)) err("probe busy");
  } else if (!strcmp(sub, "CRASH")) {
    pwm3::printLastCrash();
  } else if (!strcmp(sub, "TEST") && !strcmp(arg, "INA")) {
    float mv, v2;
    if (sscanf(line + 3, "%*s %*s %f %f", &mv, &v2) != 2) return err("usage: INV TEST INA <mV> <V>"), true;
    ina::test(mv, v2);
    out.println("OK INV TEST INA");
  } else if (!strcmp(sub, "TEST")) {
    test(arg);
  } else {
    err("unknown INV command");
  }
  return true;
}

bool handleLine(const char *line, bool wire) {
  if (strncmp(line, "INV", 3) || (line[3] && line[3] != ' ')) return false;
  char sub[12] = "", arg[20] = "";
  sscanf(line + 3, "%11s %19s", sub, arg);
  if (!strcmp(sub, "GET")) {  // 読むだけで長くかかるので、制御を待たせない
    if (prm::print(arg[0] ? arg : nullptr)) out.println("OK INV GET");
    return true;
  }
  if (!strcmp(sub, "REC")) {  // 読むだけ。頼んだ側にだけ返す
    rec::command(strstr(line, "REC") + 3, wire, NAMES, sizeof(NAMES) / sizeof(NAMES[0]));
    return true;
  }
  command(line, sub, arg, wire);
  printReport();
  return true;
}

}  // namespace inv
