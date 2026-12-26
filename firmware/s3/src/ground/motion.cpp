#include "motion.h"
#include <math.h>
#include "params.h"
#include "sections.h"

namespace motion {

static Mode md = SPEED;
static double vCmd = 0, xTgt = 0, vref = 0, integ = 0;
static double tStall = 0, tStop = 0, tIn = 0, tHold = 0;
static double vWrong = 0;  // 目標と逆に走っている間の、最も遅かった速さ
static bool arrived = false;

static double clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }

void start(double v) {
  vref = v;
  vCmd = integ = 0;
  tStall = tStop = 0;
  vWrong = 1e9;
  md = SPEED;
}
void setSpeed(double v) {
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
Mode mode() { return md; }
double vRef() { return vref; }
double target() { return xTgt; }
double freq(double v) { return v * 1000 / (2 * prm::TAU_MM); }

double electricalDeg(double x, double v) {
  return x / (2 * prm::TAU_MM) * 360 + prm::THETA_OFFSET + prm::THETA_LEAD * v / prm::V_MAX;
}

double zLimit(double f) {
  double x = 2 * M_PI * f * prm::L_COIL * 1e-3;
  double i = fmin(prm::I_COIL_MAX, prm::I_INV_MAX / prm::N_ON_MAX);  // 区間は並列なので、数の分がインバーターの電流になる
  return i * sqrt(prm::R_COIL * prm::R_COIL + x * x) / (prm::VDC / 2);
}

void limits(double v, double &lo, double &hi) {
  double z = zLimit(freq(v)), e = prm::KE * v / (prm::VDC / 2);
  lo = e - z;
  hi = e + z;
  // KE を測っていない間は、走っている向きと逆の電圧を出さない（逆起電力と足し合わさって、電流が上限を超えるため）
  if (prm::KE == 0 && v > 0.2) lo = 0;
  if (prm::KE == 0 && v < -0.2) hi = 0;
  lo = clamp(lo, -prm::M_ABS, prm::M_ABS);
  hi = clamp(hi, -prm::M_ABS, prm::M_ABS);
}

Result step(double dt, double x, double v, double &m) {
  double e = xTgt - x, goal = 0;
  if (md == SPEED) {
    goal = vCmd;
  } else if (md == GOTO) {
    // 止まれる速度までに抑える（ACC_MAX の 0.7 倍で減速する線）。近くでは距離に比例
    double top = fmin(prm::V_GOTO, sqrt(2 * 0.7 * prm::ACC_MAX * fabs(e) * 1e-3));
    goal = clamp(prm::KP_X * e * 1e-3, -top, top);
  }
  double cap = prm::RELAY ? fmin(prm::V_MAX, sections::vMax()) : prm::V_MAX;
  goal = clamp(goal, -cap, cap);
  double dv = prm::ACC_MAX * dt;
  vref = clamp(goal, vref - dv, vref + dv);
  vref = clamp(vref, v - 0.5, v + 0.5);  // 振幅が上限のとき、目標だけ先に進まないように

  double lo, hi, err = vref - v;
  limits(v, lo, hi);
  double u = prm::KE * vref / (prm::VDC / 2) + prm::KP_V * err + integ;
  if ((u < hi || err < 0) && (u > lo || err > 0)) integ += prm::KI_V * err * dt;
  integ = clamp(integ, -prm::M_ABS, prm::M_ABS);
  m = clamp(u, lo, hi);

  // --- 異常 ---
  bool still = fabs(v) < 0.02;
  bool want = fabs(vref) > 0.05 || (md == GOTO && fabs(e) > prm::POS_TOL);
  tStall = still && want ? tStall + dt : 0;
  if (tStall * 1000 > prm::T_STALL) return STALL;
  // 目標と逆に走っていて、遅くなるはずなのに速くなっている：THETA_OFFSET の間違いなど
  if (v * goal > 0) vWrong = 1e9;
  vWrong = fmin(vWrong, fabs(v));
  if (v * goal <= 0 && fabs(v) > 0.2 && fabs(v) > vWrong + 0.15) return WRONG_WAY;
  if (fabs(v) > prm::V_MAX * 1.2) return OVERSPEED;

  // --- 止まった・着いた ---
  if (md == STOPPING) {
    tStop = still && vref == 0 ? tStop + dt : 0;
    if (tStop > 0.1) return STOPPED;
  } else if (md == GOTO) {
    tIn = fabs(e) <= prm::POS_TOL && still ? tIn + dt : 0;
    if (!arrived && tIn * 1000 >= prm::T_SETTLE) {
      arrived = true;
      return ARRIVED;
    }
    if (arrived && (tHold += dt) * 1000 >= prm::HOLD_TIMEOUT) return HOLD_END;
  }
  return RUNNING;
}

}  // namespace motion
