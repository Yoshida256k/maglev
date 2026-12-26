// INV ENABLE            全 IN = Low で SD = High → 10 ms 充電 → 全脚 50 %
// INV RUN <f> <m>       3 相正弦波。f 1〜1500 Hz、m 0〜0.3
// INV STOP              m を 0 まで下げて待機（全脚 50 %）
// INV DISABLE           m を 0 まで下げてから SD = Low
// INV STATUS            状態と、割り込みの処理時間・抜け（前回の STATUS から）
// INV PROBE             出力ピンを内部で読み戻して周波数・振幅・位相を測る
// INV CRASH             前回のリセット前に、異常で止めたかどうか
// INV TEST ESTOP|HANG|PANIC   止める仕組みの確認（HANG と PANIC は再起動する）
#include "inverter_test.h"
#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_cpu.h>
#include <math.h>
#include "pwm3.h"
#include "pwm_probe.h"

namespace inv {

static const double F_MIN = 1, F_MAX = 1500;
static const double M_MAX = 0.3;          // 試験用の上限
static const double M_RAMP_PER_S = 2.0;   // RP2040 版と同じ
static const double ACCEL_HZ_S = 100.0;   // 同上
static const uint32_t PRECHARGE_MS = 10;  // 同上
static const uint32_t USB_LOST_MS = 50;   // USB の判定の一瞬の揺れでは止めない

enum State { S_OFF, S_PRECHARGE, S_IDLE, S_RUN, S_RAMPDOWN, S_FAULT };
static const char *NAMES[] = {"OFF", "PRECHARGE", "IDLE", "RUN", "RAMPDOWN", "FAULT"};
static State state = S_OFF, afterRamp = S_IDLE;
static const char *fault = "NONE";
static double fCur = 0, fTgt = 0, mCur = 0, mTgt = 0;
static uint32_t prechargeAt = 0;
static bool ready = false;

static void report() {
  pwm3::IsrStats s = pwm3::takeStats();
  Serial.printf("OK INV state=%s f=%.3f ftgt=%.3f m=%.3f mtgt=%.3f sd=%d estop=%d fault=%s isr_n=%lu isr_miss=%lu "
                "isr_avg_us=%.2f isr_max_us=%.2f isr_gap_max_us=%.2f\n",
                NAMES[state], fCur, fTgt, mCur, mTgt, pwm3::sdHigh(), pwm3::estopPressed(), fault,
                (unsigned long)s.count, (unsigned long)s.missed, s.execAvg / 240.0, s.execMax / 240.0,
                s.periodMax / 240.0);
}

static void toStop(State next) {
  pwm3::hardStop();
  state = next;
  fCur = fTgt = mCur = mTgt = 0;
}

static void rampDown(State next) {
  mTgt = 0;
  afterRamp = next;
  state = S_RAMPDOWN;
}

void begin() {
  ready = pwm3::begin();
  Serial.printf("[ground] pwm3 %s: U/V/W=GPIO%d/%d/%d SD=GPIO%d ESTOP=GPIO%d\n", ready ? "ready" : "FAILED",
                pwm3::PIN_U, pwm3::PIN_V, pwm3::PIN_W, pwm3::PIN_SD, pwm3::PIN_ESTOP);
}

void poll() {
  pwm3::kick();
  probe::poll();

  static uint32_t lastUs = micros(), usbOkMs = 0;
  uint32_t nowUs = micros();
  double dt = (nowUs - lastUs) * 1e-6;
  if (dt < 0.001) return;
  lastUs = nowUs;

  bool on = state != S_OFF && state != S_FAULT;
  if (on && pwm3::estopPressed()) pwm3::hardStop();  // 割り込みを逃しても、押されている間は必ず止める
  if (on && (pwm3::trip() != pwm3::TRIP_NONE || pwm3::estopPressed())) {
    fault = pwm3::trip() == pwm3::TRIP_LOOP ? "LOOP" : "ESTOP";
    toStop(S_FAULT);
    Serial.printf("EVT INV FAULT %s\n", fault);
    report();
    return;
  }
  // USB が抜けた・COM ポートが閉じられた（アプリの終了など）
  if (Serial.isConnected()) usbOkMs = millis();
  if (on && millis() - usbOkMs > USB_LOST_MS && !(state == S_RAMPDOWN && afterRamp == S_OFF)) {
    fault = "USB";  // 次につないだときに分かるように残す
    if (state == S_PRECHARGE) toStop(S_OFF);
    else rampDown(S_OFF);
  }

  if (state == S_PRECHARGE) {
    if (millis() - prechargeAt < PRECHARGE_MS) return;
    if (pwm3::startSine()) state = S_IDLE;
    return;
  }
  if (state != S_RUN && state != S_RAMPDOWN) return;

  double ms = M_RAMP_PER_S * dt, fs = ACCEL_HZ_S * dt;
  mCur = mCur < mTgt ? fmin(mCur + ms, mTgt) : fmax(mCur - ms, mTgt);
  if (state == S_RUN) fCur = fCur < fTgt ? fmin(fCur + fs, fTgt) : fmax(fCur - fs, fTgt);
  pwm3::setWave((uint32_t)(fCur / pwm3::CARRIER_HZ * 4294967296.0), (int32_t)lround(mCur * 32768.0));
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

static void err(const char *msg) { Serial.printf("ERR INV %s\n", msg); }

static void test(const char *what) {
  if (!strcmp(what, "ESTOP")) {
    // 非常停止ピンを内側から Low に引く（オープンドレインなので、スイッチがつながっていてもぶつからない）
    gpio_num_t p = (gpio_num_t)pwm3::PIN_ESTOP;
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
    if (pwm3::trip() == pwm3::TRIP_ESTOP)
      Serial.printf("OK INV TEST ESTOP sd %d->%d in %.2f us\n", was, now, dt / 240.0);
    else
      err("estop interrupt did not fire");
  } else if (!strcmp(what, "HANG")) {
    Serial.println("OK INV TEST HANG");
    delay(20);
    for (;;) {
    }  // 100 ms で割り込みが SD = Low、500 ms でウォッチドッグが再起動
  } else if (!strcmp(what, "PANIC")) {
    Serial.println("OK INV TEST PANIC");
    delay(20);
    abort();
  } else {
    err("usage: INV TEST ESTOP|HANG|PANIC");
  }
}

bool handleLine(const char *line) {
  if (strncmp(line, "INV", 3) || (line[3] && line[3] != ' ')) return false;
  char sub[12] = "", arg[12] = "";
  sscanf(line + 3, "%11s %11s", sub, arg);

  if (!sub[0] || !strcmp(sub, "STATUS")) {
    report();
  } else if (!ready) {
    err("pwm init failed");
  } else if (!strcmp(sub, "ENABLE")) {
    if (state == S_OFF || state == S_FAULT) {
      if (pwm3::estopPressed()) return err("estop pressed"), true;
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
    double f, m;
    if (sscanf(line + 3, "%*s %lf %lf", &f, &m) != 2) return err("usage: INV RUN <f_hz> <m>"), true;
    if (!(f >= F_MIN && f <= F_MAX)) return err("f out of range 1-1500"), true;
    if (!(m >= 0 && m <= M_MAX + 1e-9)) return err("m out of range 0-0.30"), true;
    if (state != S_IDLE && state != S_RUN) return err("not ready (enable first)"), true;
    fTgt = f;
    mTgt = m;
    state = S_RUN;
    report();
  } else if (!strcmp(sub, "STOP")) {
    if (state == S_RUN) rampDown(S_IDLE);
    report();
  } else if (!strcmp(sub, "DISABLE")) {
    if (state == S_RUN || state == S_RAMPDOWN) {
      rampDown(S_OFF);
    } else {
      toStop(S_OFF);
      fault = "NONE";
    }
    report();
  } else if (!strcmp(sub, "PROBE")) {
    if (!probe::start(fCur)) err("probe busy");
  } else if (!strcmp(sub, "CRASH")) {
    pwm3::printLastCrash();
  } else if (!strcmp(sub, "TEST")) {
    test(arg);
  } else {
    err("unknown INV command");
  }
  return true;
}

}  // namespace inv
