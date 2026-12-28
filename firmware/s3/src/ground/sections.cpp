#include "sections.h"
#include <Arduino.h>
#include <math.h>
#include "course.h"
#include "params.h"

// 1 ms ごとに計算する。S3 には倍精度の計算回路がないので、単精度だけを使う
#pragma GCC diagnostic warning "-Wdouble-promotion"

namespace sections {

static const float HYST = 10;      // 境目に止まったとき、切り替えを繰り返さないための余裕 [mm]
static const float EDGE = 2;       // 2 つの端に、これより近づいたら選び直す [mm]
static const float V_AHEAD = 0.3f; // これより速ければ、進む側を早めに用意する [m/s]
static uint16_t mask = 0;          // 飛ばすように指示しているまとまり
static uint32_t at[MAX_SEC];       // 指示を変えた時刻
static uint16_t moving = 0;        // 「使う」に戻してから、まだ T_RELAY_OFF_MAX たっていないかもしれないまとまり
static uint16_t moved = 0;         // 一度でも動かしたまとまり
static int first = -1;             // 使う 2 つのうち、手前のほう。−1 = まだ選んでいない

void begin() {
  for (int p : PINS) {
    digitalWrite(p, LOW);
    pinMode(p, OUTPUT);
  }
  mask = moving = 0;
}

bool IRAM_ATTR set(uint16_t skip) {
  // 実物のリレーは MAX_SEC 組しかないので、設定（N_SEC）が間違っていても、同時に飛ばす数をここで抑えれば短絡しない
  int n = course::sectionCount();
  if (n > MAX_SEC) n = MAX_SEC;
  if (skip && (skip >> n || __builtin_popcount(skip) > n - USE)) return false;
  const uint32_t now = millis();
  for (int i = 0; i < MAX_SEC; i++) {
    uint16_t b = 1u << i;
    if ((skip ^ mask) & b) at[i] = now, moved |= b;
    digitalWrite(PINS[i], skip & b ? HIGH : LOW);
  }
  moving = (moving | mask) & ~skip;
  mask = skip;
  return true;
}

uint16_t IRAM_ATTR skipped() { return mask; }

uint16_t IRAM_ATTR sure() {
  uint16_t m = moving;  // 表示の側（別のコア）からも呼ばれるので、ここでは書き換えない
  if (m) {
    const uint32_t now = millis();
    for (int i = 0; i < MAX_SEC; i++)
      if ((m >> i & 1) && now - at[i] > prm::T_RELAY_OFF_MAX) m &= ~(1u << i);  // 時計は 1 ms 刻みなので、> にして、まるまる待つ
  }
  return ~(mask | m);
}

int IRAM_ATTR used() {
  return course::sectionCount() - __builtin_popcount((uint16_t)~sure());  // set() は、ないまとまりを受けない
}

uint16_t IRAM_ATTR guess() {
  uint16_t g = 0xFFFF;
  const uint32_t now = millis();
  for (int i = 0; moved && i < MAX_SEC; i++) {
    if (!(moved >> i & 1)) continue;
    bool skip = mask >> i & 1;
    if ((now - at[i] >= (skip ? prm::T_RELAY_ON_MAX : prm::T_RELAY_OFF_MAX) / 2) == skip) g &= ~(1u << i);
  }
  return g;
}

void IRAM_ATTR forget() { first = -1; }

// 台車の中心にいちばん近い境目をはさむ 2 つ
static int IRAM_ATTR nearest(float x) { return (int)floorf((x - prm::L_CART_MM / 2) / course::sectionLen() - 0.5f); }

uint16_t IRAM_ATTR wanted(float x, float v) {
  const int n = course::sectionCount();
  const float len = course::sectionLen(), all = n * len, ahead = fabsf(v) * (prm::T_RELAY_OFF_MAX + prm::T_MARGIN);
  const bool line = course::straight();
  if (first >= 0) {
    float tail = x - prm::L_CART_MM - first * len;                       // 手前のまとまりの始まりから、台車の後ろの端まで
    if (!line) tail -= all * roundf((tail - len / 2) / all);             // 円：いちばん近い 1 周に直す
    float head = tail + prm::L_CART_MM;
    if (v > V_AHEAD && tail >= len + HYST) first++;                      // 前へ進んで、手前のほうを抜けた
    else if (v < -V_AHEAD && head <= len - HYST) first--;                // 後へ進んで、先のほうを抜けた
    else if (tail < EDGE + (v < 0 ? ahead : 0) || head > 2 * len - EDGE - (v > 0 ? ahead : 0)) first = nearest(x);  // 2 つからはみ出しそう
  } else {
    first = nearest(x);
  }
  if (line) first = first < 0 ? 0 : first > n - USE ? n - USE : first;   // 端でつながっていない
  else first = ((first % n) + n) % n;
  uint16_t use = (1u << first) | (1u << ((first + 1) % n));
  return ((1u << n) - 1) & ~use;
}

void IRAM_ATTR toward(uint16_t want) {
  moving &= ~sure();                                 // 時間がたったものは、もう見なくてよい
  if (mask & ~want) set(mask & want);                // 使うものを、先に戻す
  else if (!(uint16_t)(~want & ~sure())) set(want);  // 使うものが全部、確実になってから飛ばす
}

bool IRAM_ATTR late(float x) {
  const int n = course::sectionCount();
  const float len = course::sectionLen();
  const uint16_t s = sure();
  for (int i = (int)floorf((x - prm::L_CART_MM) / len), b = (int)floorf(x / len); i <= b; i++) {
    int k = course::straight() ? i : ((i % n) + n) % n;
    if (k >= 0 && k < n && !(s & (1u << k))) return true;
  }
  return false;
}

float IRAM_ATTR vMax() {
  int n = course::sectionCount();
  if (n <= USE || n > MAX_SEC) return 0;
  // 台車が手前のまとまりを抜けてから、次に使うまとまりに入るまでの距離の間に、「使う」に戻し終える
  float room = course::sectionLen() - prm::L_CART_MM - 4 * HYST, t = prm::T_RELAY_OFF_MAX + prm::T_MARGIN;
  return room <= 0 ? 0 : t > 0 ? room / t : 1e3f;
}

}  // namespace sections
