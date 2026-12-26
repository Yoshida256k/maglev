// INV ENABLE            全 IN = Low で SD = High → 10 ms 充電 → 全脚 50 %（FAULT のときは先に RESET）
// INV RUN <f> <m> [変化率]  3 相正弦波。f 1〜1500 Hz、m 0〜M_ABS、変化率 [Hz/s]（省略すると RAMP_F_HZ_PER_S）
// INV DC <deg> <m> [秒]  直流励磁：電気角を固定する。既定 10 秒、最長 60 秒で止まる
// INV DIR <FWD|REV>     回る向き（止めてから）
// INV STOP              m を 0 まで下げて待機（全脚 50 %）
// INV DISABLE           m を 0 まで下げてから SD = Low
// INV ESTOP             すぐに SD = Low、FAULT へ
// INV RESET             FAULT の解除（OFF へ）
// INV SET <名前> <値> / GET [名前] / DEFAULTS / SAVE   パラメータ（params.h）
// INV STATUS            状態と、割り込みの処理時間・抜け（前回の STATUS から）
// INV PROBE             出力ピンを内部で読み戻して周波数・振幅・位相を測る
// INV CRASH             前回のリセット前に、異常で止めたかどうか
// INV TEST ESTOP|HANG|PANIC   止める仕組みの確認（HANG と PANIC は再起動する）
#include "inverter.h"
#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_cpu.h>
#include <math.h>
#include "params.h"
#include "pwm3.h"
#include "pwm_probe.h"

namespace inv {

static const double F_MIN = 1, F_MAX = 1500;
static const double M_STOP_PER_S = 2.0;   // 止めるときに m を下げる速さ。パラメータで遅くできないようにする
static const uint32_t PRECHARGE_MS = 10;
static const double DC_M_MAX = 0.3, DC_SLEW_DEG_S = 90, DC_SEC_DEF = 10, DC_SEC_MAX = 60;
static const uint32_t USB_LOST_MS = 50;   // USB の判定の一瞬の揺れでは止めない

enum State { S_OFF, S_PRECHARGE, S_IDLE, S_RUN, S_DC, S_RAMPDOWN, S_FAULT };
static const char *NAMES[] = {"OFF", "PRECHARGE", "IDLE", "RUN", "DC", "RAMPDOWN", "FAULT"};
static State state = S_OFF, afterRamp = S_IDLE;
static const char *fault = "NONE";
static double fCur = 0, fTgt = 0, mCur = 0, mTgt = 0;
static double fRamp = 0;     // この運転での周波数の変化率 [Hz/s]
static double dcDeg = 0, dcTgt = 0;
static uint32_t prechargeAt = 0, dcUntil = 0;
static bool rev = false;
static bool ready = false;

// V/f 制限（要求仕様_ファーム 3.3）：コイルのインピーダンスから、その周波数で流してよい振幅を求める。
// 逆起電力は入れていないので、加速中は安全側になる。区間は並列なので、台数分がインバーターの電流になる
static double mLimit(double f) {
  double x = 2 * M_PI * fabs(f) * prm::L_COIL * 1e-3;
  double i = fmin(prm::I_COIL_MAX, prm::I_INV_MAX / prm::N_ON_MAX);
  return fmin(prm::M_ABS, i * sqrt(prm::R_COIL * prm::R_COIL + x * x) / (prm::VDC / 2));
}

static double toward(double v, double target, double step) {
  return v < target ? fmin(v + step, target) : fmax(v - step, target);
}

static uint32_t phase(double deg) { return (uint32_t)(int64_t)llround(deg / 360.0 * 4294967296.0); }

static void output(double f) {
  double s = f / pwm3::CARRIER_HZ * 4294967296.0;
  pwm3::setWave((int32_t)(rev ? -s : s), (int32_t)lround(mCur * 32768.0));
}

static void report() {
  pwm3::IsrStats s = pwm3::takeStats();
  Serial.printf("OK INV state=%s f=%.3f ftgt=%.3f m=%.4f mtgt=%.3f mlim=%.4f theta=%.1f dir=%s sd=%d estop=%d fault=%s isr_n=%lu isr_miss=%lu "
                "isr_avg_us=%.2f isr_max_us=%.2f isr_gap_max_us=%.2f\n",
                NAMES[state], fCur, fTgt, mCur, mTgt, mLimit(fCur), pwm3::theta() * (360.0 / 4294967296.0),
                rev ? "REV" : "FWD", pwm3::sdHigh(), pwm3::estopPressed(), fault,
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
  if (state == S_RAMPDOWN) {
    mCur = toward(mCur, 0, M_STOP_PER_S * dt);
  } else if (state == S_RUN) {
    // 上げるときは f を先に、下げるときは m を先に。どの瞬間も m ≤ mLimit(f) になる。
    // m を 0 のまま f だけ上げきると台車がついてこないので、制限の内側では f と m を同時に動かす
    double fNext = toward(fCur, fTgt, fRamp * dt), ms = prm::RAMP_M_PER_S * dt;
    if (fNext < fCur) {
      mCur = toward(mCur, fmin(mTgt, mLimit(fTgt)), ms);
      if (mCur <= mLimit(fNext)) fCur = fNext;
    } else {
      fCur = fNext;
      mCur = toward(mCur, fmin(mTgt, mLimit(fCur)), ms);
    }
    mCur = fmin(mCur, mLimit(fCur));
  } else if (state == S_DC) {
    double d = remainder(dcTgt - dcDeg, 360.0);
    dcDeg += toward(0, d, DC_SLEW_DEG_S * dt);
    pwm3::setTheta(phase(dcDeg));
    mCur = fmin(toward(mCur, fmin(mTgt, mLimit(0)), prm::RAMP_M_PER_S * dt), mLimit(0));
    if ((int32_t)(millis() - dcUntil) >= 0) {
      Serial.println("EVT INV DC TIMEOUT");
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

static void err(const char *msg) { Serial.printf("ERR INV %s\n", msg); }

static void errRange(const char *what, double lo, double hi) {
  Serial.printf("ERR INV %s out of range %g-%g\n", what, lo, hi);
}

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
  char sub[12] = "", arg[20] = "";
  sscanf(line + 3, "%11s %19s", sub, arg);

  if (!sub[0] || !strcmp(sub, "STATUS")) {
    report();
  } else if (!ready) {
    err("pwm init failed");
  } else if (!strcmp(sub, "ENABLE")) {
    if (state == S_FAULT) return err("fault (INV RESET first)"), true;
    if (state == S_OFF) {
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
    double f, m, a = prm::RAMP_F_HZ_PER_S;
    if (sscanf(line + 3, "%*s %lf %lf %lf", &f, &m, &a) < 2) return err("usage: INV RUN <f_hz> <m> [hz_per_s]"), true;
    if (!(f >= F_MIN && f <= F_MAX)) return err("f out of range 1-1500"), true;
    if (!(m >= 0 && m <= prm::M_ABS + 1e-9)) return errRange("m", 0, prm::M_ABS), true;
    if (!(a >= 0.1 && a <= 100000)) return err("hz_per_s out of range 0.1-100000"), true;
    if (state != S_IDLE && state != S_RUN && state != S_DC) return err("not ready (enable first)"), true;
    if (state == S_DC) fCur = 0;  // 引き寄せた角度から回し始める
    fTgt = f;
    mTgt = m;
    fRamp = a;
    state = S_RUN;
    report();
  } else if (!strcmp(sub, "DC")) {
    double deg, m, sec = DC_SEC_DEF;
    if (sscanf(line + 3, "%*s %lf %lf %lf", &deg, &m, &sec) < 2) return err("usage: INV DC <deg> <m> [sec]"), true;
    if (!(fabs(deg) <= 3600)) return err("deg out of range"), true;
    double hi = fmin(DC_M_MAX, prm::M_ABS);
    if (!(m >= 0 && m <= hi + 1e-9)) return errRange("m", 0, hi), true;
    if (!(sec >= 1 && sec <= DC_SEC_MAX)) return errRange("sec", 1, DC_SEC_MAX), true;
    if (state != S_IDLE && state != S_DC) return err("not ready (enable / stop first)"), true;
    dcTgt = deg;
    if (state == S_IDLE) dcDeg = deg;  // 最初は m = 0 なので、すぐその角度にしてよい
    dcUntil = millis() + (uint32_t)(sec * 1000);
    fCur = fTgt = 0;
    mTgt = m;
    state = S_DC;
    report();
  } else if (!strcmp(sub, "DIR")) {
    if (state != S_OFF && state != S_IDLE) return err("stop first"), true;
    if (!strcmp(arg, "FWD")) rev = false;
    else if (!strcmp(arg, "REV")) rev = true;
    else return err("usage: INV DIR <FWD|REV>"), true;
    report();
  } else if (!strcmp(sub, "STOP")) {
    if (state == S_RUN || state == S_DC) rampDown(S_IDLE);
    report();
  } else if (!strcmp(sub, "ESTOP")) {
    toStop(S_FAULT);  // 止まっていても、RESET するまで動かせないようにする
    fault = "CMD";
    Serial.println("EVT INV FAULT CMD");
    report();
  } else if (!strcmp(sub, "RESET")) {
    if (pwm3::estopPressed()) return err("estop pressed"), true;
    if (state == S_FAULT) {
      toStop(S_OFF);
      pwm3::clearTrip();
      fault = "NONE";
    }
    report();
  } else if (!strcmp(sub, "DISABLE")) {
    if (state == S_RUN || state == S_DC || state == S_RAMPDOWN) {
      rampDown(S_OFF);
    } else if (state != S_FAULT) {  // FAULT は RESET でだけ解除する
      toStop(S_OFF);
      fault = "NONE";
    }
    report();
  } else if (!strcmp(sub, "SET") || !strcmp(sub, "DEFAULTS")) {
    if (state != S_OFF && state != S_IDLE && state != S_FAULT) return err("stop first"), true;
    double v;
    if (sub[0] == 'D') {
      prm::defaults();
      Serial.println("OK INV DEFAULTS");
    } else if (sscanf(line + 3, "%*s %*s %lf", &v) != 1) {
      err("usage: INV SET <name> <value>");
    } else if (prm::set(arg, v)) {
      prm::print(arg);
      Serial.printf("OK INV SET %s\n", arg);
    }
  } else if (!strcmp(sub, "GET")) {
    if (prm::print(arg[0] ? arg : nullptr)) Serial.println("OK INV GET");
  } else if (!strcmp(sub, "SAVE")) {
    // フラッシュに書く間は PWM の割り込みが止まるので、SD = Low のときだけ
    if (state != S_OFF && state != S_FAULT) return err("disable first"), true;
    if (prm::save()) Serial.println("OK INV SAVE");
    else err("save failed");
  } else if (!strcmp(sub, "PROBE")) {
    if (!probe::start(rev ? -fCur : fCur)) err("probe busy");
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
