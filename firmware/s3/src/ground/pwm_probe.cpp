#include "pwm_probe.h"
#include <Arduino.h>
#include <esp_cpu.h>
#include <math.h>
#include <soc/gpio_reg.h>
#include "pwm3.h"
#include "console.h"

namespace probe {

struct Pulse {
  uint32_t center, width;  // [CPU サイクル]。center は測定開始から
};
static const int MAXP = 2100;             // 1 相あたり（約 0.1 秒分）
static const uint32_t CPU_HZ = 240000000;
static const uint32_t GAP = CPU_HZ / 1000000;  // 読み取りが 1 µs より空いたら（無線の割り込みなど）、その間のパルスは使わない
static const double PERIOD = (double)CPU_HZ / pwm3::CARRIER_HZ;

static Pulse *buf[3];
static int cnt[3];
static uint32_t samples, elapsed;
static double freq;
static volatile bool busy = false, done = false;

static void IRAM_ATTR sample() {
  const int pin[3] = {pwm3::PIN_U, pwm3::PIN_V, pwm3::PIN_W};
  const uint32_t mask = (1u << pin[0]) | (1u << pin[1]) | (1u << pin[2]);
  const uint32_t t0 = esp_cpu_get_cycle_count(), len = CPU_HZ / 10;
  uint32_t rise[3] = {0, 0, 0}, last = 0, n = 0;
  bool ok[3] = {false, false, false};  // 立ち上がりを見てから、読み取りの空きがない
  uint32_t prev = REG_READ(GPIO_IN_REG) & mask;
  bool late = true;  // 直前の回で空いた
  for (;;) {
    uint32_t in = REG_READ(GPIO_IN_REG) & mask;
    uint32_t t = esp_cpu_get_cycle_count() - t0;
    n++;
    // ピンを読んだ後、時刻を取る前に割り込まれると、空いた間の変化は次の回に見える。だから次の回も使わない
    bool now = t - last > GAP;
    bool gap = now || late;
    late = now;
    if (gap) ok[0] = ok[1] = ok[2] = false;
    uint32_t mid = (t + last) / 2;  // 変化は前回と今回の間に起きた
    uint32_t diff = in ^ prev;
    if (diff) {
      for (int i = 0; i < 3; i++) {
        uint32_t b = 1u << pin[i];
        if (!(diff & b)) continue;
        if (in & b) {
          rise[i] = mid;
          ok[i] = !gap;
        } else if (ok[i] && cnt[i] < MAXP) {
          buf[i][cnt[i]++] = {(rise[i] + mid) / 2, mid - rise[i]};
          ok[i] = false;
        }
      }
    }
    prev = in;
    last = t;
    if (t > len) break;
  }
  samples = n;
  elapsed = last;
}

struct Fit {
  double mean, amp, ph;  // duty の平均・振幅、t = 0 での位相 [°]
};

// duty = a + b sin(ωt) + c cos(ωt) の最小二乗。パルスが所々抜けていてもよい
static Fit fit(const Pulse *p, int from, int to, double f) {
  if (f == 0) {  // 正弦波を出していないとき。負の f は逆回り
    double sum = 0;
    for (int k = from; k < to; k++) sum += p[k].width / PERIOD;
    return {sum / (to - from), 0, 0};
  }
  double m[3][4] = {};
  for (int k = from; k < to; k++) {
    double w = 2 * M_PI * f * p[k].center / CPU_HZ;
    double x[3] = {1, sin(w), cos(w)}, y = p[k].width / PERIOD;
    for (int r = 0; r < 3; r++) {
      for (int c = 0; c < 3; c++) m[r][c] += x[r] * x[c];
      m[r][3] += x[r] * y;
    }
  }
  for (int r = 0; r < 3; r++) {
    if (fabs(m[r][r]) < 1e-9) return {0, 0, 0};
    for (int q = 0; q < 3; q++) {
      if (q == r) continue;
      double g = m[q][r] / m[r][r];
      for (int c = r; c < 4; c++) m[q][c] -= g * m[r][c];
    }
  }
  double a = m[0][3] / m[0][0], b = m[1][3] / m[1][1], c = m[2][3] / m[2][2];
  return {a, sqrt(b * b + c * c), atan2(c, b) * 180 / M_PI};
}

static double wrap180(double d) {
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  return d;
}

static char result[320];

static void analyze() {
  if (cnt[0] < 200 || cnt[1] < 200 || cnt[2] < 200) {
    snprintf(result, sizeof(result), "OK INV PROBE pulses=%d,%d,%d (no pwm) sd=%d", cnt[0], cnt[1], cnt[2], pwm3::sdHigh());
    return;
  }
  // キャリア：抜けのない隣どうしの間隔の平均
  double sum = 0;
  int ns = 0;
  for (int k = 1; k < cnt[0]; k++) {
    double d = buf[0][k].center - buf[0][k - 1].center;
    if (d < PERIOD * 1.5) {
      sum += d;
      ns++;
    }
  }
  double dMin = 1, dMax = 0, skew = 0;
  for (int i = 0; i < 3; i++)
    for (int k = 0; k < cnt[i]; k++) {
      double d = buf[i][k].width / PERIOD;
      dMin = fmin(dMin, d);
      dMax = fmax(dMax, d);
    }
  for (int i = 1; i < 3; i++)  // 同じ周期の U のパルスと中心を比べる
    for (int k = 0, u = 0; k < cnt[i]; k++) {
      while (u < cnt[0] && (double)buf[0][u].center + PERIOD / 2 < buf[i][k].center) u++;
      if (u >= cnt[0]) break;
      double d = fabs((double)buf[0][u].center - buf[i][k].center);
      if (d < PERIOD / 2) skew = fmax(skew, d);
    }
  Fit r[3];
  for (int i = 0; i < 3; i++) r[i] = fit(buf[i], 0, cnt[i], freq);
  // 周波数：前半と後半の位相のずれから
  int h = cnt[0] / 2;
  double f = 0;
  if (freq != 0) {
    double span = (buf[0][cnt[0] - 1].center - buf[0][0].center) / 2.0 / CPU_HZ;
    f = freq + wrap180(fit(buf[0], h, cnt[0], freq).ph - fit(buf[0], 0, h, freq).ph) / 360 / span;
  }
  snprintf(result, sizeof(result), "OK INV PROBE fc=%.1f f=%.3f m=%.4f,%.4f,%.4f phV=%.2f phW=%.2f mean=%.4f,%.4f,%.4f "
                "duty_min=%.4f duty_max=%.4f skew_ns=%.0f pulses=%d,%d,%d sample_ns=%.0f sd=%d",
                ns ? CPU_HZ / (sum / ns) : 0, f, 2 * r[0].amp, 2 * r[1].amp, 2 * r[2].amp,
                wrap180(r[1].ph - r[0].ph), wrap180(r[2].ph - r[0].ph), r[0].mean, r[1].mean, r[2].mean, dMin, dMax,
                skew / CPU_HZ * 1e9, cnt[0], cnt[1], cnt[2], (double)elapsed / samples / CPU_HZ * 1e9, pwm3::sdHigh());
}

// 計算は 0.1 秒以上かかるので、loop() ではなくこのタスク（コア 0）で済ませる
static void task(void *) {
  sample();
  analyze();
  done = true;
  vTaskDelete(nullptr);
}

bool start(double fHz) {
  if (busy) return false;
  for (int i = 0; i < 3; i++) {
    if (!buf[i]) buf[i] = (Pulse *)heap_caps_malloc(MAXP * sizeof(Pulse), MALLOC_CAP_INTERNAL);
    if (!buf[i]) return false;
    cnt[i] = 0;
  }
  freq = fHz;
  done = false;
  busy = xTaskCreatePinnedToCore(task, "probe", 6144, nullptr, 1, nullptr, 0) == pdPASS;
  return busy;
}

void poll() {
  if (!busy || !done) return;
  busy = false;
  out.println(result);
}

}  // namespace probe
