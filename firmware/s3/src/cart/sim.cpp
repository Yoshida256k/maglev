// SIM 1 / SIM 0         模擬走行の開始（位置 0・停止）/ 終了
// SIM POS <mm>          位置を決めて止める
// SIM KE <V/(m/s)>      逆起電力（1 相のピーク）。推力も同じ値で決まる（1 A あたり 1.5 × KE [N]）
// SIM MASS <kg> / FRICTION <N> / OFFSET <deg>   質量・摩擦・磁石の取り付けのずれ
// SIM DRAG <N/(m/s)²>   速さの 2 乗に比例する抵抗（最初の値 0.02。30 km/h で 1.4 N）
// SIM DROP <V>         IGBT・ダイオードで減る電圧（1 相のピーク）
// SIM CART <KE> <kg> <N> <V> <倍率>   KE・質量・摩擦・DROP と、床の磁石に引っかかる力の倍率（1 = 最初の試験用レールの計算値、0 = なし。直線だけ）を
//                       まとめて決める。操作アプリが、直線の模擬走行を始めるときに送る。どれも SIM 0 で最初の値に戻る
// SIM LOCK <0|1>        台車を押さえて動かなくする
// SIM MUTE <ms>         その間、送信を止める
// SIM JUMP <mm>         位置を飛ばす
// SIM PUSH <m/s>        台車を押して、その分だけ速さを変える（負の値は逆向き）
// SIM RAIL <mm> [<磁極の間隔 mm> <駆動磁石の列 mm> <ohm> <mH>]
//                       直線のレール（両端で止まる壁つき）にする。0 で円。[ ] を省くと円と同じ寸法・コイル
// SIM RING <数> <ohm> <mH>   円のコースのまとまりの数（1〜10）と、まとまり 1 つ・1 相のコイル。全部直列につながる。SIM 0 で 5 つに戻る
// SIM HALL <0|1>        位置を、模擬のホールセンサーで読んで送る
// SIM IMU <0|1>         模擬の IMU の角速度も使う（円のコース。SIM HALL 1 と一緒に使う）
// SIM GAP <ms>          その間、マーカーを読めなくする
// SIM ERR               ホールで計算した位置と、模擬の本当の位置の差（前に聞いてからの平均と最大）。電圧の角度のずれ（ang）と、指令の古さも
// SIM GET               今の値を表示
#include "sim.h"
#include <Arduino.h>
#include <math.h>
#include "hall.h"
#include "reply.h"

namespace sim {

// 寸法 [m] と、まとまり 1 つ・1 相のコイル [ohm, H]。円は decisions/013（70 回巻き）、直線は SIM RAIL で受け取る
struct Dim { float tau, cart, R, L, sec; };
static const Dim CIRCLE = {0.0375f, 0.1875f, 0.84f, 0.58e-3f, 0.6f};
static Dim dim = CIRCLE;
static const float TRACK = 3.0f;
static const uint32_t DRIVE_TIMEOUT_US = 50000;

static volatile bool enabled = false, locked = false;
static const float KE0 = 0.6f, MASS0 = 0.5f, FRICTION0 = 0.15f, DRAG0 = 0.02f;  // 仮の値。試験用レールの計算値は SIM CART で受け取る
static volatile float ke = KE0, mass = MASS0, friction = FRICTION0, offsetDeg = 0, drop = 0, cog = 0, drag = DRAG0;
static double x = 0;  // 周回数を含む [m]
static int lap = 0;   // x が何周目か
static const int MAX_SEC = 10;
static float iq = 0, id = 0;            // 使っているまとまりの電流（直列なので、どこも同じ）
static float sq[MAX_SEC], sd[MAX_SEC];  // 飛ばしているまとまりの電流（リレーで短絡されたコイルを回る）
static uint16_t inLine = 0xFFFF;        // 今、使っているまとまり
static float v = 0, force = 0, iPeak = 0, shortPeak = 0, stalePeak = 0;  // stalePeak：指令が古い間の電流
static float rail = 0;    // 直線のレールの長さ [m]。0 = 円
static int hits = 0;      // 端の壁に当たった回数
static volatile bool hall = false, gyro = false;
static uint32_t gapUntil = 0;  // この時刻まで、マーカーを読めない
static double errSum = 0;     // SIM ERR 用
static float errMax = 0;
static int errN = 0;
static float angSum = 0, angSq = 0, angMax = 0, ageMax = 0;  // 電圧の角度の、台車から見たずれ [°] と、指令の古さ [ms]
static int angN = 0;
static float covMin = 1;  // 出力中、磁石が、使っているまとまりに乗っていた割合の最小
static uint32_t stepUs = 0;  // 計算にかかった時間
static uint32_t lastUs = 0, muteUntil = 0;
static proto::SimDrive drv;
static bool haveDrv = false;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

bool IRAM_ATTR on() { return enabled; }
bool IRAM_ATTR hallOn() { return enabled && hall; }

// マーカー磁石（同じ向き）の前のセンサー 6 個。波の形は、磁石の面から 15 mm の所の計算値（docs/decisions/009）。
// 感度と中心のばらつき、取り付けのずれ（最大 0.4 mm）、雑音も入れる
void IRAM_ATTR hallVolts(float wave, float *v) {
  using ::adc::N;
  static const float H[N] = {210, 190, 205, 185, 220, 195}, C[N] = {1700, 1640, 1665, 1690, 1625, 1650}, OFF[N] = {0.3f, -0.4f, 0.1f, 0.4f, -0.2f, -0.3f};
  static const float A[] = {-0.452f, 0.848f, 0.413f, 0.144f, 0.039f, 0.008f};  // 平均と、1〜5 倍の成分
  const bool blind = gapUntil && (int32_t)(millis() - gapUntil) < 0;
  static float ck[N], sk[N], made = 0;  // センサーの場所。1 波の長さが変わったときだけ計算する
  for (int k = 0; made != wave && k < N; k++) {
    float p = ((k - (N - 1) / 2.0f) / N + OFF[k] / wave) * 2 * (float)M_PI;
    ck[k] = cosf(p), sk[k] = sinf(p);
  }
  made = wave;
  const float t0 = (float)(fmod(x * 1000 / wave, 1.0) + 0.2) * 2 * (float)M_PI, c0 = cosf(t0), s0 = sinf(t0);
  uint32_t rnd = esp_random();
  for (int k = 0; k < N; k++, rnd >>= 5) {
    float c = c0 * ck[k] - s0 * sk[k], b1 = 0, b2 = 0;
    for (int n = 5; n > 0; n--) {
      float b0 = A[n] + 2 * c * b1 - b2;
      b2 = b1, b1 = b0;
    }
    float f = blind ? -1 : A[0] + c * b1 - b2;  // 磁石がなければ、いちばん低い値のまま
    v[k] = C[k] + H[k] * f + ((int)(rnd & 31) - 15.5f) * 0.3f;  // 雑音 ±4.7 mV
  }
}

bool IRAM_ATTR imuOn() { return enabled && gyro; }

// MPU6050 の性能の表より悪めの値：0 点のずれ 20 °/s、目盛りのずれ 3 %、雑音 ±0.5 °/s
bool IRAM_ATTR imuSpeed(float &mm_s) {
  const float R_MM = TRACK * 1000 / (2 * (float)M_PI), RAD = (float)M_PI / 180;
  float noise = ((int)(esp_random() % 1001) - 500) * 1e-3f;
  mm_s = v * 1000 * 1.03f + (20 + noise) * RAD * R_MM;
  return true;
}

double IRAM_ATTR trueMm() { return x * 1000; }
uint32_t IRAM_ATTR at() { return lastUs; }

void IRAM_ATTR checkHall() {
  if (!hallOn()) return;
  float e = ::hall::simError();
  if (isnan(e)) return;
  portENTER_CRITICAL(&mux);
  errSum += e;
  errN++;
  errMax = fmaxf(errMax, fabsf(e));
  portEXIT_CRITICAL(&mux);
}

void place(double mm) {
  portENTER_CRITICAL(&mux);
  x = mm * 1e-3;
  lap = rail > 0 ? 0 : (int)floor(x / TRACK);
  v = 0;
  portEXIT_CRITICAL(&mux);
}

bool IRAM_ATTR muted() { return muteUntil && (int32_t)(millis() - muteUntil) < 0; }

void onDrive(const proto::SimDrive &d) {
  portENTER_CRITICAL(&mux);
  drv = d;
  haveDrv = true;
  portEXIT_CRITICAL(&mux);
}

// 床の磁石に、前後に引っかかる力 [mN]（cad/test_rail/forces.py --disc 2 --cog の出力。操作アプリの js/slip.js と同じ表）。
// レール 1 枚（229 mm）ごとの繰り返し。i 番目は、台車の中心がレールの始まりから 229 × i ÷ 76 mm のとき
static const int COG_N = 76;
static const DRAM_ATTR int16_t COG[COG_N] = {
  19, 13, 12, 14, 18, 20, 20, 15, 5, -8, -14, -16, -12, -7, -8, -13, -18, -11, 13,
  58, 122, 192, 246, 227, 44, -254, -320, -202, 28, 232, 337, 220, -139, -279, -244, -169, -91, -30,
  20, 72, 138, 213, 262, 234, 96, -108, -254, -226, -32, 187, 268, 163, -41, -213, -271, -238, -164,
  -96, -56, -35, -28, -24, -20, -16, -9, 1, 9, 11, 11, 5, 3, 6, 19, 31, 34, 30,
};
static float IRAM_ATTR cogForce(float center) {  // center [m]
  float p = fmaxf(center, 0) * (COG_N / 0.229f);
  int i = (int)p;
  float u = p - i;
  i %= COG_N;
  return (COG[i] * (1 - u) + COG[i + 1 < COG_N ? i + 1 : 0] * u) * 1e-3f;
}

// 磁石の列のうち、それぞれの区間に乗っている割合
static void IRAM_ATTR coverage(float pos, const Dim &g, float *c) {
  const int N = 15;
  for (int s = 0; s < MAX_SEC; s++) c[s] = 0;
  for (int k = 0; k < N; k++) {
    float p = pos - g.cart * (k + 0.5f) / N;
    if (p < 0) p += TRACK;
    int s = (int)(p / g.sec);
    if (s < MAX_SEC) c[s] += 1.0f / N;
  }
}

// 1 ms ごとに呼ぶので、チップに計算回路のある単精度だけで計算する（倍精度だと 1 ms に収まらない）
void IRAM_ATTR step() {
  uint32_t now = micros(), from = lastUs;  // from から now までの動きを計算する
  float dt = (now - from) * 1e-6f;
  lastUs = now;
  if (!enabled) return;
  if (dt > 0.02f) dt = 0.02f;
  portENTER_CRITICAL(&mux);
  proto::SimDrive d = drv;
  const Dim g = dim;
  bool ok = haveDrv && now - d.t_us < DRIVE_TIMEOUT_US;
  float pos = (float)(x - lap * (double)TRACK), v0 = v;
  portEXIT_CRITICAL(&mux);

  // 使っているまとまりは全部直列。飛ばしたまとまりのコイルは、リレーで両端がつながっている（台車が乗ると、逆起電力の電流が回ってブレーキになる）
  float share[MAX_SEC], cov = 0;
  coverage(pos, g, share);
  int count = (int)ceilf((rail > 0 ? rail : TRACK) / g.sec - 1e-3f), ns = 0;
  if (count > MAX_SEC) count = MAX_SEC;
  for (int s = 0; s < count; s++) ns += inLine >> s & 1;
  for (int s = 0; haveDrv && s < count; s++) {
    const uint16_t b = 1u << s;
    if ((d.sections & b) && !(inLine & b)) {         // 使うほうへ：磁束が変わらないように、電流が混ざる
      iq = (ns * iq + sq[s]) / (ns + 1), id = (ns * id + sd[s]) / (ns + 1);
      ns++, inLine |= b;
    } else if (!(d.sections & b) && (inLine & b)) {  // 飛ばす：それまでの電流が、短絡されたコイルに残る
      sq[s] = iq, sd[s] = id;
      ns--, inLine &= ~b;
    }
  }
  for (int s = 0; s < count; s++)
    if (inLine >> s & 1) cov += share[s];
  const float M = mass, KE_ = ke;
  const float R = g.R, L = g.L, TAU = g.tau;
  const bool live = ok && d.on && ns > 0;
  // 電波が混むと、模擬のための指令（実機にはない）が最大 50 ms 遅れる。その間の値は、制御やリレーの良し悪しではないので、別に数える
  const bool fresh = now - d.t_us < 15000;
  if (ok && d.on && fresh && cov < covMin) covMin = cov;
  const float vamp = live ? d.m_q15 / 32767.0f * d.vdc_10mv * 0.01f / 2 : 0, f = d.step_mhz * 1e-3f;
  // from のときの、台車から見た電圧の角度 [回転]。q：推力になる向き（台車の電気角 + 90°）
  const float turn0 = d.theta * (1 / 4294967296.0f) + f * ((int32_t)(from - d.t_us) * 1e-6f) - offsetDeg / 360 - 0.25f;
  if (live && fresh && fabsf(v0) > 0.05f) {
    float t = turn0 - pos / (2 * TAU), e = (t - roundf(t)) * 360;
    angSum += e, angSq += e * e, angMax = fmaxf(angMax, fabsf(e)), angN++;
  }
  if (live) ageMax = fmaxf(ageMax, (int32_t)(now - d.t_us) * 1e-3f);
  const int N = 5;
  const float h = dt / N, k1 = h / L, D = drop;
  const float fc = rail > 0 && cog > 0 ? cog * cogForce(pos - g.cart / 2) : 0;
  float dx = 0, fm = 0, pk = 0, ps = 0;
  // L di/dt = u − E − R i − jωL i を後退差分で解く（落ち着いた後の値が、式どおりになる）
  auto solve = [&](float &q, float &e, int n, float uq, float ud, float emf, float r, float wh) {
    float k = k1 / n, p = 1 + r * k, den = 1 / (p * p + wh * wh), a = q + k * (uq - emf), c = e + k * ud;
    q = (a * p - c * wh) * den;
    e = (c * p + a * wh) * den;
  };
  for (int k = 0; k < N; k++) {
    float wh = 2 * (float)M_PI * v0 / (2 * TAU) * h, push = 0;
    if (live) {
      float a = (turn0 + f * h * k - (pos + dx) / (2 * TAU)) * 2 * (float)M_PI;
      // 素子で減る電圧は、電流と同じ向き（大きさは一定）。電流が小さいほど大きい抵抗として計算する
      float r = ns * R + (D > 0 ? D / fmaxf(sqrtf(iq * iq + id * id), 0.02f) : 0);
      solve(iq, id, ns, vamp * cosf(a), -vamp * sinf(a), KE_ * cov * v0, r, wh);
      push = cov * iq;
      pk = fmaxf(pk, iq * iq + id * id);
    } else {
      iq = id = 0;  // SD = Low：電流はダイオードを通ってすぐ減る
    }
    for (int s = 0; s < count; s++) {
      if (inLine >> s & 1) continue;
      if (share[s] == 0 && sq[s] * sq[s] + sd[s] * sd[s] < 1e-4f) continue;  // 台車がいなくて、電流も消えた
      solve(sq[s], sd[s], 1, 0, 0, KE_ * share[s] * v0, R, wh);
      push += share[s] * sq[s];
      if (share[s] > 0) ps = fmaxf(ps, sq[s] * sq[s] + sd[s] * sd[s]);
    }
    fm = 1.5f * KE_ * push;
    float df = (friction + drag * v0 * v0) / M * h, vn = v0 + (fm + fc) / M * h;
    vn = vn > df ? vn - df : vn < -df ? vn + df : 0;  // 摩擦は止める向きにだけ働く
    v0 = locked ? 0 : vn;
    dx += v0 * h;
  }
  portENTER_CRITICAL(&mux);
  x += dx;
  while (rail <= 0 && x >= (lap + 1) * (double)TRACK) lap++;
  while (rail <= 0 && x < lap * (double)TRACK) lap--;
  if (rail > 0) {
    double lo = g.cart, hi = rail, c = x < lo ? lo : x > hi ? hi : x;
    if (c != x) {
      if (fabsf(v0) > 0.02f) hits++;
      x = c;
      v0 = 0;
    }
  }
  v = v0;
  force = fm;
  if (fresh) iPeak = fmaxf(iPeak, sqrtf(pk));
  else stalePeak = fmaxf(stalePeak, sqrtf(pk));
  shortPeak = fmaxf(shortPeak, sqrtf(ps));
  stepUs = micros() - now;
  portEXIT_CRITICAL(&mux);
}

void IRAM_ATTR fill(proto::Telemetry &t) {
  if (!enabled) return;
  portENTER_CRITICAL(&mux);
  t.lap = (int16_t)lap;
  t.pos_um = (int32_t)((x - lap * (double)TRACK) * 1e6);
  t.vel_mm_s = (int32_t)lroundf(v * 1000);
  portEXIT_CRITICAL(&mux);
  t.flags = proto::POS_VALID | proto::SIMULATED;
}

bool handleLine(const char *line) {
  if (strncmp(line, "SIM", 3) || (line[3] && line[3] != ' ')) return false;
  char sub[12] = "";
  double a = 0, e[4] = {};
  int n = sscanf(line + 3, "%11s %lf %lf %lf %lf %lf", sub, &a, e, e + 1, e + 2, e + 3);
  if (!strcmp(sub, "ERR")) {
    portENTER_CRITICAL(&mux);
    float av = errN ? errSum / errN : 0, mx = errMax;
    int cnt = errN;
    errSum = errMax = errN = 0;
    float as = angN ? angSum / angN : 0, ar = angN ? sqrtf(angSq / angN) : 0, am = angMax, ag = ageMax;
    float sp = stalePeak;
    angSum = angSq = angMax = ageMax = stalePeak = 0, angN = 0;
    portEXIT_CRITICAL(&mux);
    say("OK SIM ERR n=%d avg=%.2f max=%.2f ang=%.1f ang_rms=%.1f ang_max=%.1f age_max=%.1f i_stale=%.2f", cnt, av, mx, as, ar, am, ag, sp);
    return true;
  }
  bool ok = true;
  portENTER_CRITICAL(&mux);
  if (!strcmp(sub, "1") || (!strcmp(sub, "POS") && n == 2)) {
    x = rail > 0 && n < 2 ? dim.cart + 0.1 : a * 1e-3;
    lap = rail > 0 ? 0 : (int)floor(x / TRACK);
    hits = 0;
    v = 0;
    iPeak = shortPeak = iq = id = 0;
    for (int i = 0; i < MAX_SEC; i++) sq[i] = sd[i] = 0;
    inLine = 0xFFFF;
    covMin = 1;
    enabled = true;
  } else if (!strcmp(sub, "0")) {
    enabled = false;
    hall = false;
    gyro = false;
    gapUntil = 0;
    rail = 0;
    dim = CIRCLE;
    ke = KE0;
    mass = MASS0;
    friction = FRICTION0;
    offsetDeg = 0;
    drop = 0;
    cog = 0;
    drag = DRAG0;
    locked = false;
    muteUntil = 0;
  } else if (!strcmp(sub, "KE") && n == 2) {
    ke = a;
  } else if (!strcmp(sub, "MASS") && n == 2 && a > 0.01) {
    mass = a;
  } else if (!strcmp(sub, "FRICTION") && n == 2 && a >= 0) {
    friction = a;
  } else if (!strcmp(sub, "OFFSET") && n == 2) {
    offsetDeg = a;
  } else if (!strcmp(sub, "DRAG") && n == 2 && a >= 0) {
    drag = a;
  } else if (!strcmp(sub, "DROP") && n == 2 && a >= 0) {
    drop = a;
  } else if (!strcmp(sub, "CART") && n == 6 && a >= 0 && e[0] > 0.01 && e[1] >= 0 && e[2] >= 0 && e[3] >= 0) {
    ke = a;
    mass = e[0];
    friction = e[1];
    drop = e[2];
    cog = e[3];
  } else if (!strcmp(sub, "LOCK") && n == 2) {
    locked = a != 0;
  } else if (!strcmp(sub, "RAIL") && n == 2 && (a == 0 || (a >= 250 && a <= 3000))) {
    rail = a * 1e-3f;
    dim = CIRCLE;
    lap = 0;
  } else if (!strcmp(sub, "RAIL") && n == 6 && a <= 3000 && e[0] >= 5 && e[1] >= 1 && a >= e[1] + 10 && e[2] >= 0.01 && e[3] >= 0.001) {
    rail = a * 1e-3f;
    dim = {(float)e[0] * 1e-3f, (float)e[1] * 1e-3f, (float)e[2], (float)e[3] * 1e-3f, rail};  // 全体で 1 区間
    lap = 0;
  } else if (!strcmp(sub, "RING") && n == 4 && a >= 1 && a <= MAX_SEC && a == floor(a) && e[0] >= 0.01 && e[1] >= 0.001) {
    rail = 0;
    dim = CIRCLE;
    dim.sec = TRACK / (float)a, dim.R = e[0], dim.L = e[1] * 1e-3f;
  } else if (!strcmp(sub, "HALL") && n == 2) {
    hall = a != 0;
  } else if (!strcmp(sub, "IMU") && n == 2) {
    gyro = a != 0;
  } else if (!strcmp(sub, "GAP") && n == 2) {
    gapUntil = millis() + (uint32_t)a;
  } else if (!strcmp(sub, "MUTE") && n == 2) {
    muteUntil = millis() + (uint32_t)a;
  } else if (!strcmp(sub, "JUMP") && n == 2) {
    x += a * 1e-3;  // 何周目かは、次の step() で直る
  } else if (!strcmp(sub, "PUSH") && n == 2 && fabs(a) <= 10) {
    v += a;
  } else if (sub[0] && strcmp(sub, "GET")) {
    ok = false;
  }
  int ph = hits;
  double px = x, pv = v, pk = iPeak, ik = shortPeak, cv = covMin;
  if (!strcmp(sub, "GET")) {
    iPeak = shortPeak = 0;
    covMin = 1;
  }
  portEXIT_CRITICAL(&mux);
  if (!ok) say("ERR SIM usage: SIM 0|1|POS|KE|MASS|FRICTION|OFFSET|DRAG|DROP|CART|LOCK|MUTE|JUMP|PUSH|RAIL|RING|HALL|IMU|GAP|ERR|GET");
  else
    say("OK SIM on=%d x_mm=%.2f v=%.3f i_peak=%.2f force=%.2f ke=%.3f mass=%.3f friction=%.3f offset=%.1f lock=%d step_us=%lu cov_min=%.2f rail=%.0f hits=%d hall=%d tau=%.1f drop=%.2f cog=%.2f i_short=%.2f secs=%d",
                  enabled, px * 1000, pv, pk, force, ke, mass, friction, offsetDeg, locked, (unsigned long)stepUs, cv,
        rail * 1000, ph, hall, dim.tau * 1000, drop, cog, ik, (int)lroundf((rail > 0 ? rail : TRACK) / dim.sec));
  return true;
}

}  // namespace sim
