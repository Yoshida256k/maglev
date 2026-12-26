#include "sections.h"
#include <Arduino.h>
#include <math.h>
#include "params.h"

namespace sections {

static const double HYST = 10;  // 境目に止まったとき、ON と OFF を繰り返さないための余裕 [mm]
static uint16_t mask = 0;
static uint32_t onAt[MAX_SEC];

void begin() {
  for (int p : PINS) {
    digitalWrite(p, LOW);
    pinMode(p, OUTPUT);
  }
  mask = 0;
}

void set(uint16_t m) {
  m &= (1u << MAX_SEC) - 1;
  for (int i = 0; i < MAX_SEC; i++) {
    uint16_t b = 1u << i;
    if ((m & b) && !(mask & b)) onAt[i] = millis();
    digitalWrite(PINS[i], m & b ? HIGH : LOW);
  }
  mask = m;
}

uint16_t on() { return mask; }

uint16_t closed() {
  uint16_t c = 0;
  for (int i = 0; i < MAX_SEC; i++)
    if ((mask & (1u << i)) && millis() - onAt[i] >= prm::T_RELAY_ON_MAX) c |= 1u << i;
  return c;
}

// [from, to] mm に少しでもかかる区間
static uint16_t cover(double from, double to) {
  int n = (int)lround(prm::N_SEC);
  double len = prm::L_TRACK_MM / n;
  int a = (int)floor(from / len), b = (int)floor(to / len);
  uint16_t m = 0;
  for (int i = a; i <= b && i < a + n; i++) m |= 1u << (((i % n) + n) % n);
  return m;
}

uint16_t wanted(double x, double v) {
  double ahead = fabs(v) * (prm::T_RELAY_ON_MAX + prm::T_MARGIN), behind = fabs(v) * prm::T_RELAY_OFF_MAX;
  double from = x - prm::L_CART_MM - (v >= 0 ? behind : ahead), to = x + (v >= 0 ? ahead : behind);
  return cover(from, to) | (cover(from - HYST, to + HYST) & mask);
}

bool late(double x) { return cover(x - prm::L_CART_MM, x) & ~closed(); }

double vMax() {
  // 長さ s の範囲がかかる区間は、最も多いとき floor(s / 区間の長さ) + 2 個
  double room = (prm::N_ON_MAX - 1) * prm::L_TRACK_MM / lround(prm::N_SEC) - prm::L_CART_MM - 2 * HYST;
  double t = prm::T_RELAY_ON_MAX + prm::T_MARGIN + prm::T_RELAY_OFF_MAX;
  return room > 0 ? room / t : 0;
}

}  // namespace sections
