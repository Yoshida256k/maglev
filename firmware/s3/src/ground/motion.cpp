#include "motion.h"
#include <esp_attr.h>
#include <math.h>
#include "course.h"
#include "params.h"
#include "sections.h"

// 1 ms ごとに計算する。S3 には倍精度の計算回路がないので、単精度だけを使う
#pragma GCC diagnostic warning "-Wdouble-promotion"

namespace motion {

static Mode md = SPEED;
static double xTgt = 0;
static float vCmd = 0, vref = 0, integ = 0;
static float tStall = 0, tStop = 0, tIn = 0, tHold = 0;
static float vWrong = 0;  // 目標と逆に走っている間の、最も遅かった速さ
static float tWrong = 0;  // 逆走と見なせる状態が続いている時間 [s]
static const float WRONG_S = 0.02f;  // これだけ続いたら止める。速さの読みの短い揺れでは止めない
static bool arrived = false;

static float IRAM_ATTR clamp(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }

void start(float v) {
  vref = v;
  vCmd = integ = 0;
  tStall = tStop = tWrong = 0;
  vWrong = 1e9f;
  md = SPEED;
}
void setSpeed(float v) {
  md = SPEED;
  vCmd = v;
}
void setTarget(double x) {
  md = GOTO;
  xTgt = x;
  arrived = false;
  tIn = tHold = 0;
}
void stop() {
  if (md != STOPPING) tStop = 0;
  md = STOPPING;
}
Mode IRAM_ATTR mode() { return md; }
float IRAM_ATTR vRef() { return vref; }
double IRAM_ATTR target() { return xTgt; }
float IRAM_ATTR freq(float v) { return v * 1000 / (2 * prm::TAU_MM); }

float IRAM_ATTR electricalDeg(double x, float v) {
  return (float)x / (2 * prm::TAU_MM) * 360 + prm::THETA_OFFSET + prm::THETA_LEAD * v / prm::V_MAX;
}

float IRAM_ATTR zLimit(float f) {
  const int n = sections::used();  // コイルは直列なので、使っているまとまりの数だけ、抵抗とインダクタンスが増える
  if (n < 1) return 0;
  float x = 2 * (float)M_PI * f * prm::L_COIL * 1e-3f * n;
  float i = fminf(prm::I_COIL_MAX, prm::I_INV_MAX);
  float r = i * prm::R_COIL * n + prm::V_DROP;  // 素子で減る電圧は電流と同じ向きなので、抵抗の分とだけ足す
  return sqrtf(r * r + i * x * i * x) / (prm::VDC / 2);
}

void IRAM_ATTR limits(float v, float &lo, float &hi) {
  float z = zLimit(freq(v)), e = prm::KE * v / (prm::VDC / 2);
  if (prm::THETA_LEAD != 0) {
    // 進角の分だけ、電圧と逆起電力の向きがずれる。その差（ベクトル）でも電流が上限を超えないように、使える幅をせまくする
    float a = prm::THETA_LEAD * v / prm::V_MAX * ((float)M_PI / 180), side = e * sinf(a);
    e *= cosf(a);
    z = z > fabsf(side) ? sqrtf(z * z - side * side) : 0;
  }
  lo = e - z;
  hi = e + z;
  // KE を測っていない間は、走っている向きと逆の電圧を出さない（逆起電力と足し合わさって、電流が上限を超えるため）
  if (prm::KE == 0 && v > 0.2f) lo = 0;
  if (prm::KE == 0 && v < -0.2f) hi = 0;
  lo = clamp(lo, -prm::M_ABS, prm::M_ABS);
  hi = clamp(hi, -prm::M_ABS, prm::M_ABS);
}

Result IRAM_ATTR step(float dt, double x, float v, float &m) {
  float e = (float)(xTgt - x), goal = 0;
  if (md == SPEED) {
    goal = vCmd;
  } else if (md == GOTO) {
    // 止まれる速度までに抑える（ACC_MAX の 0.7 倍で減速する線）。近くでは距離に比例
    float top = fminf(prm::V_GOTO, sqrtf(2 * 0.7f * prm::ACC_MAX * fabsf(e) * 1e-3f));
    goal = clamp(prm::KP_X * e * 1e-3f, -top, top);
  }
  float cap = prm::RELAY ? fminf(prm::V_MAX, sections::vMax()) : prm::V_MAX;
  goal = clamp(goal, -cap, cap);
  // 直線：端で止まれる速度までに抑える。KE を測る前は、逆向きの電圧でのブレーキが使えないので、早めに落とす
  float room = 1e9f;
  if (course::straight()) {
    if ((float)x > prm::L_RAIL_MM + 5 || (float)x < prm::L_CART_MM - 5) return OFF_RAIL;  // 5 mm は読み取りの誤差
    float way = goal != 0 ? goal : v;
    room = fmaxf(0, way >= 0 ? course::hi() - (float)x : (float)x - course::lo());
    float a = (prm::KE > 0 ? 0.7f : 0.25f) * prm::ACC_MAX;
    float top = fminf(prm::KP_X * room * 1e-3f, sqrtf(2 * a * room * 1e-3f));
    goal = clamp(goal, -top, top);
  }
  float dv = prm::ACC_MAX * dt;
  vref = clamp(goal, vref - dv, vref + dv);
  vref = clamp(vref, v - 0.5f, v + 0.5f);  // 振幅が上限のとき、目標だけ先に進まないように

  float lo, hi, err = vref - v;
  limits(v, lo, hi);
  // ゲインは、まとまり 1 つ分の電圧で決めてある。使う数が変わっても、流れる電流（推力）が変わらないように、数を掛ける
  float u = prm::KE * vref / (prm::VDC / 2) + sections::used() * (prm::KP_V * err + integ);
  // 素子で減る分を、流したい電流の向きに足す（足さないと、目標の近くで電流が流れず、止まってしまう）。上限は下の clamp
  // 向きが変わる所で急に跳ばないように、0.01 の幅でなめらかにつなぐ
  // 止めるときは、遅くなるほど弱める（V_DROP が大きすぎて震えても、必ず止まって SD = Low にできるように）
  float comp = md == STOPPING ? fminf(fabsf(v) / 0.1f, 1) : 1;
  u += comp * prm::V_DROP / (prm::VDC / 2) * clamp((u - prm::KE * v / (prm::VDC / 2)) / 0.01f, -1, 1);
  if ((u < hi || err < 0) && (u > lo || err > 0)) integ += prm::KI_V * err * dt;
  integ = clamp(integ, -prm::M_ABS, prm::M_ABS);
  m = clamp(u, lo, hi);

  // --- 異常 ---
  bool still = fabsf(v) < 0.02f;
  bool want = (fabsf(vref) > 0.05f && room > 10) || (md == GOTO && fabsf(e) > prm::POS_TOL);
  tStall = still && want ? tStall + dt : 0;
  if (tStall * 1000 > prm::T_STALL) return STALL;
  // 目標と逆に走っていて、遅くなるはずなのに速くなっている：THETA_OFFSET の間違いなど
  if (v * goal > 0) vWrong = 1e9f;
  vWrong = fminf(vWrong, fabsf(v));
  bool wrong = v * goal <= 0 && fabsf(v) > 0.2f && fabsf(v) > vWrong + 0.15f;
  tWrong = wrong ? tWrong + dt : 0;
  if (tWrong >= WRONG_S) return WRONG_WAY;
  if (fabsf(v) > prm::V_MAX * 1.2f) return OVERSPEED;

  // --- 止まった・着いた ---
  if (md == STOPPING) {
    tStop = still && vref == 0 ? tStop + dt : 0;
    if (tStop > 0.1f) return STOPPED;
  } else if (md == SPEED && vCmd != 0) {
    tStop = still && room < fmaxf(2 * prm::POS_TOL, 10) ? tStop + dt : 0;
    if (tStop > 0.1f) return RAIL_END;
  } else if (md == GOTO) {
    tIn = fabsf(e) <= prm::POS_TOL && still ? tIn + dt : 0;
    if (!arrived && tIn * 1000 >= prm::T_SETTLE) {
      arrived = true;
      return ARRIVED;
    }
    if (arrived && (tHold += dt) * 1000 >= prm::HOLD_TIMEOUT) return HOLD_END;
  }
  return RUNNING;
}

}  // namespace motion
