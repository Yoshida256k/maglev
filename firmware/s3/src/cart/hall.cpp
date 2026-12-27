// HALL 1 / HALL 0       ホールセンサーの位置を使う / 使わない
// HALL WAVE <mm>        マーカーの 1 波の長さ（N から次の N まで）
// HALL CAL 1            校正を始める。台車を前（FWD）へ 1 波より長く動かす
// HALL CAL 0            校正を終える（中心・大きさ・向きを決めて保存する）
// HALL GET              今の値を表示
#include "hall.h"
#include <Arduino.h>
#include <Preferences.h>
#include <math.h>
#include "imu.h"
#include "reply.h"
#include "sim.h"

namespace hall {

struct Cal {
  float wave = 20;                 // 1 波の長さ [mm]【要確定】
  float cA = 1650, cB = 1650;      // 中心 [mV]
  float hA = 0, hB = 0;            // 片側の振れ [mV]。0 = 校正していない
  float sign = 1;                  // 前に進むと角度が減るなら −1
  bool on = false;
};
static Cal cals[2];                // 0：本物、1：模擬（SIM HALL 1。保存しない）
static const float SPAN_MIN = 60;  // これより振れが小さければ、マーカーを読めていない [mV]
// 追いかける計算（PLL）。1 波の中の角度のずれから、位置と速度をなめらかに求める
static const float WN = 2 * (float)M_PI * 15, KP = 2 * WN, KI = WN * WN;
// マーカーを読めない間、IMU の角速度で位置をつないでよい距離 [波] と時間 [s]。これを超えたら、位置は使わない
static const float BRIDGE_WAVES = 1.5f, BRIDGE_S = 0.2f;

static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static bool wasSim = false, placed = false, seen = false, calib = false;
static float a = 0, b = 0, amp = 0;       // 電圧 [mV]、大きさ（1 が校正のとき）
static double turns = 0;                  // 追いかけた位置 [波]
static float vel = 0;                     // [波/s]
static double zero = 0;                   // turns = 0 のときの位置 [mm]
static int bad = 0;
static float gap = 0, gapS = 0;           // マーカーを読めずに進んだ距離 [波] と時間 [s]
static float gyroPrev = 0;                // 前の回の、IMU から求めた速度 [波/s]
static bool gyroHave = false;
static uint32_t bridged = 0;              // IMU でつないだ回数
static float mnA, mxA, mnB, mxB, prevT;   // 校正中
static double calTurns;
static bool havePrev;
static uint32_t lastUs = 0, stepUs = 0;

static Cal &cal() { return cals[sim::hallOn()]; }
static float wrap(float t) { return t - roundf(t); }

void begin() {
  analogReadResolution(12);
  Preferences p;
  if (!p.begin("maglev-hall", true)) return;
  Cal c;
  if (p.getBytesLength("cal") == sizeof(c) && p.getBytes("cal", &c, sizeof(c)) == sizeof(c) && c.wave >= 2 && c.wave <= 500) cals[0] = c;
  p.end();
}

static void save() {
  if (sim::hallOn()) return;
  Preferences p;
  if (!p.begin("maglev-hall", false)) return;
  p.putBytes("cal", &cals[0], sizeof(Cal));
  p.end();
}

bool on() { return cal().on; }
bool ready() { return cal().on && placed && seen; }

static void calStep() {
  mnA = fminf(mnA, a), mxA = fmaxf(mxA, a), mnB = fminf(mnB, b), mxB = fmaxf(mxB, b);
  float hA = (mxA - mnA) / 2, hB = (mxB - mnB) / 2;
  if (hA < SPAN_MIN / 2 || hB < SPAN_MIN / 2) return;
  float t = atan2f((b - (mxB + mnB) / 2) / hB, (a - (mxA + mnA) / 2) / hA) / (2 * (float)M_PI);
  if (havePrev) calTurns += wrap(t - prevT);
  prevT = t;
  havePrev = true;
}

void step() {
  uint32_t now = micros();
  float dt = (now - lastUs) * 1e-6f;
  lastUs = now;
  bool s = sim::hallOn();
  if (s != wasSim) {
    wasSim = s;
    placed = seen = calib = false;
    if (s) cals[1] = Cal();  // 模擬のセンサーは、毎回、校正する前から始める
  }
  Cal c = cal();
  if (!c.on && !calib && !s && now % 50000 > 1500) return;  // 使っていない間は、表示のためにときどき読むだけ
  float va, vb;
  if (s) {
    sim::hallVolts(c.wave, va, vb);
  } else {
    // 電圧への正確な換算（analogReadMilliVolts）は 1 回 約 150 µs と遅い。中心と大きさは校正で決めるので、おおよその値でよい
    va = analogRead(PIN_A) * (3100 / 4095.0f);
    vb = analogRead(PIN_B) * (3100 / 4095.0f);
  }
  float mmS = 0;
  const bool gyro = imu::speed(mmS);
  portENTER_CRITICAL(&mux);
  a = va, b = vb;
  if (calib) calStep();
  if (c.on && c.hA > 0 && dt < 0.02f) {
    float ca = (a - c.cA) / c.hA, sb = (b - c.cB) / c.hB;
    amp = sqrtf(ca * ca + sb * sb);
    float m = c.sign * atan2f(sb, ca) / (2 * (float)M_PI);
    if (!seen) turns = m, vel = gap = gapS = 0, bad = 0, seen = true, gyroHave = false;  // 読み直す前の速度との差は足さない
    // IMU からは速度の「変化」だけをもらう。0 点のずれが位置に入らず、IMU が途切れても続けられる
    float w = mmS / c.wave;
    if (gyro && gyroHave) vel += w - gyroPrev;
    gyroPrev = w;
    turns += vel * dt;  // 今の時刻まで進めてから、マーカーとのずれを直す
    float e = wrap(m - (float)(turns - floor(turns)));
    if (amp < 0.4f || amp > 1.8f || fabsf(e) > 0.35f) {
      bad++;
      gap += fabsf(vel) * dt;
      gapS += dt;
      if (gyro && bad == 6) bridged++;
    } else {
      bad = 0;
      gap = gapS = 0;
      turns += KP * e * dt;
      vel += KI * e * dt;
    }
    if (bad > 5 && !(gyro && gap < BRIDGE_WAVES && gapS < BRIDGE_S)) {  // マーカーを見失った。もう一度 PLACE で教えるまで、位置は使わない
      placed = seen = false;
      vel = 0;
    }
  } else if (c.on) {
    placed = seen = false;  // 読む間隔が空きすぎた
  }
  gyroHave = gyro && c.on;
  portEXIT_CRITICAL(&mux);
  stepUs = micros() - now;
}

float simError() {
  float w = cal().wave;
  portENTER_CRITICAL(&mux);
  float e = placed && seen ? (float)(zero + turns * w - sim::trueMm()) : NAN;
  portEXIT_CRITICAL(&mux);
  return e;
}

void fill(proto::Telemetry &t) {
  float w = cal().wave;
  portENTER_CRITICAL(&mux);
  t.lap = 0;
  t.pos_um = (int32_t)((zero + turns * w) * 1000);
  t.vel_mm_s = (int32_t)lroundf(vel * w);
  t.flags = placed && seen ? proto::POS_VALID : 0;
  portEXIT_CRITICAL(&mux);
}

bool place(double mm) {
  if (!on()) return false;
  float w = cal().wave;
  portENTER_CRITICAL(&mux);
  placed = seen = false;  // 前の位置は忘れて、今のマーカーから読み直す
  portEXIT_CRITICAL(&mux);
  delay(60);  // 計算が落ち着くまで
  portENTER_CRITICAL(&mux);
  zero = mm - turns * w;
  placed = seen && bad == 0;
  portEXIT_CRITICAL(&mux);
  return placed;
}

bool handleLine(const char *line) {
  if (strncmp(line, "HALL", 4) || (line[4] && line[4] != ' ')) return false;
  char sub[8] = "GET";
  double x = 0;
  int n = sscanf(line + 4, "%7s %lf", sub, &x);
  Cal &c = cal();
  if (!strcmp(sub, "1")) {
    if (!(c.hA > 0)) return say("ERR HALL not calibrated"), true;
    placed = seen = false;
    c.on = true;
    save();
  } else if (!strcmp(sub, "0")) {
    c.on = calib = false;
    save();
  } else if (!strcmp(sub, "WAVE") && n == 2) {
    if (!(x >= 2 && x <= 500)) return say("ERR HALL WAVE out of range 2-500"), true;
    c.wave = x;
    placed = false;
    save();
  } else if (!strcmp(sub, "CAL") && n == 2 && x == 1) {
    portENTER_CRITICAL(&mux);
    mnA = mnB = 1e9, mxA = mxB = -1e9;
    calTurns = 0;
    havePrev = false;
    calib = true;
    portEXIT_CRITICAL(&mux);
  } else if (!strcmp(sub, "CAL") && n == 2) {
    if (!calib) return say("ERR HALL run HALL CAL 1 first"), true;
    calib = false;
    float hA = (mxA - mnA) / 2, hB = (mxB - mnB) / 2;
    if (!(hA >= SPAN_MIN && hB >= SPAN_MIN)) return say("ERR HALL signal too small a=%.0f b=%.0f mV", fmaxf(hA, 0), fmaxf(hB, 0)), true;
    if (fabs(calTurns) < 0.8) return say("ERR HALL move more than one wave"), true;
    portENTER_CRITICAL(&mux);
    c.cA = (mxA + mnA) / 2, c.cB = (mxB + mnB) / 2, c.hA = hA, c.hB = hB;
    c.sign = calTurns > 0 ? 1 : -1;
    placed = seen = false;
    portEXIT_CRITICAL(&mux);
    save();
  } else if (strcmp(sub, "GET")) {
    return say("ERR HALL usage: HALL 1|0|GET|WAVE <mm>|CAL <1|0>"), true;
  }
  say("OK HALL on=%d cal=%d busy=%d pos=%d x=%.1f a=%.0f b=%.0f amp=%.2f wave=%.2f ha=%.0f hb=%.0f sign=%.0f moved=%.2f us=%lu bridge=%lu",
      c.on, c.hA > 0, calib, placed && seen, zero + turns * c.wave, a, b, amp, c.wave, c.hA, c.hB, c.sign, calTurns, (unsigned long)stepUs, (unsigned long)bridged);
  return true;
}

}  // namespace hall
