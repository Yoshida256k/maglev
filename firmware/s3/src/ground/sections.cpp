#include "sections.h"
#include <Arduino.h>
#include <math.h>
#include "course.h"
#include "params.h"

// 1 ms ごとに計算する。S3 には倍精度の計算回路がないので、単精度だけを使う
#pragma GCC diagnostic warning "-Wdouble-promotion"

namespace sections {

static const float HYST = 10;  // 境目に止まったとき、ON と OFF を繰り返さないための余裕 [mm]
static uint16_t mask = 0;
static uint32_t onAt[MAX_SEC];

void begin() {
  for (int p : PINS) {
    digitalWrite(p, LOW);
    pinMode(p, OUTPUT);
  }
  mask = 0;
}

void IRAM_ATTR set(uint16_t m) {
  m &= (1u << MAX_SEC) - 1;
  for (int i = 0; i < MAX_SEC; i++) {
    uint16_t b = 1u << i;
    if ((m & b) && !(mask & b)) onAt[i] = millis();
    digitalWrite(PINS[i], m & b ? HIGH : LOW);
  }
  mask = m;
}

uint16_t IRAM_ATTR on() { return mask; }

uint16_t IRAM_ATTR closed() {
  uint16_t c = 0;
  for (int i = 0; i < MAX_SEC; i++)
    if ((mask & (1u << i)) && millis() - onAt[i] >= prm::T_RELAY_ON_MAX) c |= 1u << i;
  return c;
}

// [from, to] mm に少しでもかかる区間
static uint16_t IRAM_ATTR cover(float from, float to) {
  int n = (int)lroundf(prm::N_SEC);
  float len = course::sectionLen();
  int a = (int)floorf(from / len), b = (int)floorf(to / len);
  uint16_t m = 0;
  if (course::straight()) {  // 端でつながっていないので、レールの外は数えない
    int last = (int)fminf((float)MAX_SEC, (float)course::sectionCount()) - 1;
    for (int i = a < 0 ? 0 : a; i <= b && i <= last; i++) m |= 1u << i;
    return m;
  }
  for (int i = a; i <= b && i < a + n; i++) m |= 1u << (((i % n) + n) % n);
  return m;
}

uint16_t IRAM_ATTR wanted(float x, float v) {
  float ahead = fabsf(v) * (prm::T_RELAY_ON_MAX + prm::T_MARGIN), behind = fabsf(v) * prm::T_RELAY_OFF_MAX;
  float from = x - prm::L_CART_MM - (v >= 0 ? behind : ahead), to = x + (v >= 0 ? ahead : behind);
  return cover(from, to) | (cover(from - HYST, to + HYST) & mask);
}

bool IRAM_ATTR late(float x) { return cover(x - prm::L_CART_MM, x) & ~closed(); }

int IRAM_ATTR maxOn() {
  int all = course::sectionCount(), n = (int)ceilf(prm::N_ON_MAX);
  if (!prm::RELAY) return all;
  int now = __builtin_popcount(mask);  // INV RELAY で、N_ON_MAX より多く選んでいることがある
  return now > n ? now : n < all ? n : all;
}

float IRAM_ATTR vMax() {
  // 長さ s の範囲がかかる区間は、最も多いとき floorf(s / 区間の長さ) + 2 個
  float room = (prm::N_ON_MAX - 1) * course::sectionLen() - prm::L_CART_MM - 2 * HYST;
  float t = prm::T_RELAY_ON_MAX + prm::T_MARGIN + prm::T_RELAY_OFF_MAX;
  return room > 0 ? room / t : 0;
}

}  // namespace sections
