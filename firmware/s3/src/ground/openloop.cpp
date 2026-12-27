#include "openloop.h"
#include <esp_attr.h>
#include <math.h>
#include "params.h"

// 1 ms ごとに計算する。S3 には倍精度の計算回路がないので、単精度だけを使う
#pragma GCC diagnostic warning "-Wdouble-promotion"

namespace openloop {

static bool ok = false;
static float pos = 0, vel = 0, tgt = 0, from = 0, top = 0, wait = 0;
static int left = 0;
static enum { PULL, GO, SETTLE } phase = PULL;

void place(float x) {
  pos = x;
  vel = 0;
  left = 0;
  ok = true;
}
void forget() {
  ok = false;
  vel = 0;
  left = 0;
}
bool known() { return ok; }
float IRAM_ATTR x() { return pos; }
float IRAM_ATTR v() { return vel; }
int legs() { return left; }
bool pulling() { return phase == PULL; }

void start(float target, float vmax, int legs) {
  from = pos;
  tgt = target;
  top = vmax;
  left = legs;
  phase = PULL;
  wait = vel = 0;
}

void stop() {
  left = 0;
  if (phase == PULL) phase = SETTLE;
}

Result IRAM_ATTR step(float dt, bool atFull) {
  if (phase == GO) {
    float e = (tgt - pos) * 1e-3f, a = prm::ACC_OPEN;
    float lim = fminf(top, sqrtf(2 * 0.9f * a * fabsf(e)));  // 目標で止まれる速度
    float goal = left > 0 ? copysignf(lim, e) : 0;        // left = 0：途中で止める
    vel += fmaxf(-a * dt, fminf(a * dt, goal - vel));
    pos += vel * dt * 1000;
    bool there = left > 0 && fabsf(tgt - pos) < 0.1f && fabsf(vel) < 0.02f;
    if (there) pos = tgt;
    if (there || (left == 0 && vel == 0)) {
      vel = wait = 0;
      phase = SETTLE;
    }
    return RUNNING;
  }
  if (phase == PULL && !atFull) return RUNNING;
  wait += dt;
  if (wait * 1000 < prm::T_PULL) return RUNNING;  // 揺れが収まるまで待つ
  wait = 0;
  if (phase == SETTLE) {
    if (left > 0) left--;
    if (left == 0) return DONE;
    float t = tgt;
    tgt = from;
    from = t;
  }
  phase = GO;
  return RUNNING;
}

}  // namespace openloop
