// HALL 1 / HALL 0       ホールセンサーの位置を使う / 使わない
// HALL WAVE <mm>        マーカー磁石の間隔（1 波）
// HALL CAL 1            校正を始める。台車を前（FWD）へ 1 波より長く動かす
// HALL CAL 0            校正を終える（1 個ずつの中心と振れ・大きさ・向きを決めて保存する。付け間違いがあれば断る）
// HALL GET              今の値を表示
#include "hall.h"
#include <Arduino.h>
#include <Preferences.h>
#include <math.h>
#include "imu.h"
#include "reply.h"
#include "sim.h"

namespace hall {

using adc::N;

struct Cal {
  float wave = 76;                 // 1 波の長さ = マーカー磁石の間隔 [mm]
  float c[N] = {}, h[N] = {};      // センサーごとの中心と、片側の振れ [mV]。振れが 0 = 校正していない
  float amp = 1;                   // 6 個を合わせた cos・sin の大きさ（波の形で決まる。0.7〜0.95 くらい）
  float sign = 1;                  // 前に進むと角度が減るなら −1
  bool on = false;
};
static Cal cals[2];                // 0：本物、1：模擬（SIM HALL 1。保存しない）
static const float SPAN_MIN = 25;  // これより振れが小さければ、マーカーを読めていない [mV]
// 正しく付いていれば、大きさは台車のどこでもほぼ同じ（計算では平均の 0.86〜1.13 倍）。1 個の裏返し・入れ違い・断線では 0.68 倍以下になる所がある
static const float AMP_LO = 0.75f, AMP_HI = 1.35f;
static const uint32_t STALE_US = 20000;  // これより古い値しかなければ、読めていない
static const uint32_t LOOK_MS = 3000;  // 使っていなくても、HALL の命令か look() からこの間は、表示のために読む
// 追いかける計算（PLL）。1 波の中の角度のずれから、位置と速度をなめらかに求める
static const float WN = 2 * (float)M_PI * 15, KP = 2 * WN, KI = WN * WN;
// マーカーを読めない間、IMU の角速度で位置をつないでよい距離 [波] と時間 [s]。これを超えたら、位置は使わない
static const float BRIDGE_WAVES = 1.5f, BRIDGE_S = 0.2f;

static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static bool wasSim = false, placed = false, seen = false, calib = false;
static float volt[N];                     // 電圧 [mV]
static float amp = 0;                     // 大きさ（1 が校正のとき）
static bool fresh = false;                // 電圧を読めている
static volatile uint32_t askedMs = 0;     // 最後に HALL の命令か look() を受けた時刻（LOOK_MS）
static double turns = 0;                  // 追いかけた位置 [波]
static float vel = 0;                     // [波/s]
static double zero = 0;                   // turns = 0 のときの位置 [mm]
static int bad = 0;
static float gap = 0, gapS = 0;           // マーカーを読めずに進んだ距離 [波] と時間 [s]
static float gyroPrev = 0;                // 前の回の、IMU から求めた速度 [波/s]
static bool gyroHave = false;
static uint32_t bridged = 0;              // IMU でつないだ回数
// 校正中：いちばん低い値と高い値。途中の値も間を空けて取っておき、終わってから、動いた長さと大きさのむらを調べる
static float mn[N], mx[N], moved = 0;
static const int ROWS = 256;
static int16_t rows[ROWS][N];             // [1/8 mV]
static int nRow;
static uint32_t rowEvery, rowCount;
static float cosK[N], sinK[N];            // 1 波の中での、センサーの場所
static uint32_t lastUs = 0, stepUs = 0;

static Cal &IRAM_ATTR cal() { return cals[sim::hallOn()]; }
static float IRAM_ATTR wrap(float t) { return t - roundf(t); }

void begin() {
  for (int k = 0; k < N; k++) {
    float t = (k - (N - 1) / 2.0f) / N * 2 * (float)M_PI;
    cosK[k] = cosf(t), sinK[k] = sinf(t);
  }
  if (!adc::begin()) Serial.println("[cart] hall adc FAILED");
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

bool IRAM_ATTR on() { return cal().on; }
bool ready() { return cal().on && placed && seen; }

// 6 個の値 → 1 波を 1 周とする cos・sin。中心のずれと、2・3・4 倍の細かいゆがみは、6 個を足すと打ち消し合う
static void IRAM_ATTR combine(const Cal &c, const float *v, float &x, float &y) {
  x = y = 0;
  for (int k = 0; k < N; k++) {
    float n = (v[k] - c.c[k]) / c.h[k] * (2.0f / N);
    x += n * cosK[k];
    y -= n * sinK[k];
  }
}

static void IRAM_ATTR calStep() {
  for (int k = 0; k < N; k++) mn[k] = fminf(mn[k], volt[k]), mx[k] = fmaxf(mx[k], volt[k]);
  if (rowCount++ % rowEvery) return;
  if (nRow == ROWS) {  // いっぱいになったら 1 つおきに間引く
    for (int i = 0; i < ROWS / 2; i++) memcpy(rows[i], rows[2 * i], sizeof(rows[0]));
    nRow = ROWS / 2;
    rowEvery *= 2;
  }
  for (int k = 0; k < N; k++) rows[nRow][k] = (int16_t)(volt[k] * 8);
  nRow++;
}

// 校正を終えて c に入れる。使えない値なら、理由を返事にして false
static bool calEnd(Cal &c) {
  int low = 0;
  for (int k = 0; k < N; k++) {
    c.c[k] = (mx[k] + mn[k]) / 2;
    c.h[k] = fmaxf((mx[k] - mn[k]) / 2, 0);
    if (c.h[k] < c.h[low]) low = k;
  }
  if (!(c.h[low] >= SPAN_MIN)) return say("ERR HALL signal too small n=%d h=%.0f mV", low + 1, c.h[low]), false;
  float turn = 0, prev = 0, sum = 0, lo = 1e9, hi = 0;
  for (int i = 0; i < nRow; i++) {
    float v[N], x, y;
    for (int k = 0; k < N; k++) v[k] = rows[i][k] / 8.0f;
    combine(c, v, x, y);
    float t = atan2f(y, x) / (2 * (float)M_PI), r = sqrtf(x * x + y * y);
    if (i) turn += wrap(t - prev);
    prev = t;
    sum += r, lo = fminf(lo, r), hi = fmaxf(hi, r);
  }
  moved = turn;
  c.amp = sum / nRow;
  c.sign = turn > 0 ? 1 : -1;
  if (fabsf(turn) < 0.95f) return say("ERR HALL move more than one wave"), false;
  if (lo < AMP_LO * c.amp || hi > AMP_HI * c.amp) return say("ERR HALL sensors do not match lo=%.2f hi=%.2f", lo / c.amp, hi / c.amp), false;
  return true;
}

void IRAM_ATTR step() {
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
  const bool use = c.on || calib || (askedMs && millis() - askedMs < LOOK_MS);
  adc::run(use);  // 模擬のセンサーのときも、本物と同じ負担で確かめるために動かす
  if (!use) {
    fresh = false;
    return;
  }
  float v[N];
  uint32_t at = now;  // 測った時刻
  bool ok = true;
  if (s) sim::hallVolts(c.wave, v), at = sim::at();
  else ok = adc::read(v, at) && now - at < STALE_US;
  float mmS = 0;
  const bool gyro = imu::speed(mmS);
  portENTER_CRITICAL(&mux);
  fresh = ok;
  if (ok) memcpy(volt, v, sizeof(volt));
  if (ok && calib) calStep();
  if (ok && c.on && c.h[0] > 0 && dt < 0.02f) {
    float x, y;
    combine(c, v, x, y);
    amp = sqrtf(x * x + y * y) / c.amp;
    float m = c.sign * atan2f(y, x) / (2 * (float)M_PI);
    if (!seen) turns = m, vel = gap = gapS = 0, bad = 0, seen = true, gyroHave = false;  // 読み直す前の速度との差は足さない
    // IMU からは速度の「変化」だけをもらう。0 点のずれが位置に入らず、IMU が途切れても続けられる
    float w = mmS / c.wave;
    if (gyro && gyroHave) vel += w - gyroPrev;
    gyroPrev = w;
    turns += vel * dt;  // 今の時刻まで進めてから、マーカーとのずれを直す
    float e = wrap(m - (float)(turns - floor(turns)) + vel * (now - at) * 1e-6f);  // 測ってから今までに進んだ分を足して比べる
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

uint32_t IRAM_ATTR at() { return lastUs; }

float IRAM_ATTR simError() {
  float w = cal().wave;
  portENTER_CRITICAL(&mux);
  float e = placed && seen ? (float)(zero + (turns - vel * (int32_t)(lastUs - sim::at()) * 1e-6f) * w - sim::trueMm()) : NAN;
  portEXIT_CRITICAL(&mux);
  return e;
}

void IRAM_ATTR fill(proto::Telemetry &t) {
  float w = cal().wave;
  portENTER_CRITICAL(&mux);
  t.lap = 0;
  t.pos_um = (int32_t)((zero + turns * w) * 1000);
  t.vel_mm_s = (int32_t)lroundf(vel * w);
  t.flags = placed && seen ? proto::POS_VALID : 0;
  portEXIT_CRITICAL(&mux);
}

void IRAM_ATTR fill(proto::Sensors &s) {
  const Cal &c = cal();
  portENTER_CRITICAL(&mux);
  s.flags |= (c.on ? proto::HALL_ON : 0) | (c.h[0] > 0 ? proto::HALL_CAL : 0) | (calib ? proto::HALL_BUSY : 0) |
             (fresh ? proto::HALL_READ : 0) | (wasSim ? proto::HALL_SIM : 0);
  for (int k = 0; k < N; k++) s.hall_mv[k] = fresh ? (uint16_t)lroundf(fmaxf(volt[k], 0)) : 0;
  s.hall_amp = seen ? (uint16_t)lroundf(fminf(amp, 60) * 1000) : 0;
  portEXIT_CRITICAL(&mux);
}

void look() { askedMs = millis(); }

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
  askedMs = millis();
  if (!strcmp(sub, "1")) {
    if (!(c.h[0] > 0)) return say("ERR HALL not calibrated"), true;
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
    for (int k = 0; k < N; k++) mn[k] = 1e9, mx[k] = -1e9;
    nRow = 0;
    rowEvery = 1;
    rowCount = 0;
    moved = 0;
    calib = true;
    portEXIT_CRITICAL(&mux);
  } else if (!strcmp(sub, "CAL") && n == 2) {
    if (!calib) return say("ERR HALL run HALL CAL 1 first"), true;
    portENTER_CRITICAL(&mux);
    calib = false;  // ここから先、途中の値は変わらない
    portEXIT_CRITICAL(&mux);
    Cal t = c;
    if (!calEnd(t)) return true;
    portENTER_CRITICAL(&mux);
    c = t;
    placed = seen = false;
    portEXIT_CRITICAL(&mux);
    save();
  } else if (strcmp(sub, "GET")) {
    return say("ERR HALL usage: HALL 1|0|GET|WAVE <mm>|CAL <1|0>"), true;
  }
  for (int i = 0; i < 20 && !fresh; i++) delay(1);  // 止めていたときは、始めてから読めるまで待つ
  char vs[48], hs[48];
  int i = 0, j = 0;
  for (int k = 0; k < N; k++) {
    i += snprintf(vs + i, sizeof(vs) - i, k ? ",%.0f" : "%.0f", volt[k]);
    j += snprintf(hs + j, sizeof(hs) - j, k ? ",%.0f" : "%.0f", c.h[k]);
  }
  say("OK HALL on=%d cal=%d busy=%d pos=%d x=%.1f v=%s amp=%.2f wave=%.2f h=%s sign=%.0f moved=%.2f us=%lu bridge=%lu read=%d", c.on, c.h[0] > 0, calib,
      placed && seen, zero + turns * c.wave, vs, amp, c.wave, hs, c.sign, moved, (unsigned long)stepUs, (unsigned long)bridged, fresh);
  return true;
}

}  // namespace hall
