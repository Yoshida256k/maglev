// INV REC                               残っている運転の一覧
// INV REC GET <番号> <始まり> <個数> [間引き]   1 ms ごとの記録。間引き 5 なら 5 ms ごと（振幅は平均、古さと計算時間は最大）
// INV REC SENS <番号> <始まり> <個数>         台車のセンサーの値
//   返事は、頼んだ側だけに "REC <番号> <始まり> <個数> <base64>" の行と、最後に "OK INV REC GET ... n=<送った個数>"
//   入りきらなければ途中までで終わるので、続きから頼み直す。出力が入っている間は読めない
#include "rec.h"
#include <Arduino.h>
#include <mbedtls/base64.h>
#include "console.h"
#include "../common/board_info.h"

namespace rec {

static const uint32_t FAST_N = 200000, SLOW_N = 2048;  // 6.4 MB と 64 KB
static const uint32_t TAIL_MS = 1000;                  // 出力が切れた後も残す時間
static const int RUNS = 24, PER_LINE = 20;             // 1 行に入れる個数。線の 1 行（wire::MAX_LINE）に収まる
static const int MAX_USB = 400, MAX_WIRE = 140;        // 1 回に送る個数の上限。線は、送信待ち（8 KB）に入る分まで

struct Run {
  uint32_t id, atMs;
  uint32_t fast, nFast, slow, nSlow;  // 通し番号での始まりと、個数
  char why[12];
};
static Fast *fastBuf = nullptr;
static Slow *slowBuf = nullptr;
static uint32_t fastAt = 0, slowAt = 0;  // 次に書く通し番号
static Run runs[RUNS];
static uint32_t nRun = 0;                // 今までの運転の数。番号は 1 から
static bool active = false, wasOn = false;
static uint32_t offMs = 0;

void begin() {
  fastBuf = (Fast *)ps_malloc(FAST_N * sizeof(Fast));
  slowBuf = (Slow *)ps_malloc(SLOW_N * sizeof(Slow));
  if (!fastBuf || !slowBuf) {
    free(fastBuf), free(slowBuf);
    fastBuf = nullptr, slowBuf = nullptr;
    Serial.println("[ground] recorder: no PSRAM. runs are not recorded");  // 記録だけができない。運転はできる
  }
}

static Run &IRAM_ATTR last() { return runs[(nRun - 1) % RUNS]; }

bool IRAM_ATTR recording(bool on) {
  if (!fastBuf) return false;
  if (on && !wasOn) {  // 出力が入るたびに、新しい運転にする
    Run &r = runs[nRun++ % RUNS];
    r = {};
    r.id = nRun;
    r.atMs = millis();
    r.fast = fastAt;
    r.slow = slowAt;
    strcpy(r.why, "NONE");
    active = true;
  }
  if (!on && wasOn) offMs = millis();
  wasOn = on;
  if (active && !on && millis() - offMs > TAIL_MS) active = false;
  return active;
}

void IRAM_ATTR add(const Fast &f) {
  fastBuf[fastAt++ % FAST_N] = f;
  last().nFast++;
}

void IRAM_ATTR add(const Slow &s) {
  slowBuf[slowAt++ % SLOW_N] = s;
  last().nSlow++;
}

void fault(const char *why) {
  if (nRun && active) strlcpy(last().why, why, sizeof(last().why));
}

// 上書きされずに残っている最初の位置（運転の始まりから数えて）
static uint32_t lost(uint32_t start, uint32_t n, uint32_t at, uint32_t cap) {
  uint32_t oldest = at > cap ? at - cap : 0;
  return oldest <= start ? 0 : min(oldest - start, n);
}

static bool line(bool wire, const char *s, size_t n) { return console::reply(wire, s, n); }

template <class T>
static bool sendRows(bool wire, uint32_t id, uint32_t from, const T *rows, int n) {
  static char s[wire::MAX_LINE];
  size_t used = snprintf(s, sizeof(s), "REC %lu %lu %d ", (unsigned long)id, (unsigned long)from, n), got = 0;
  if (mbedtls_base64_encode((unsigned char *)s + used, sizeof(s) - used, &got, (const unsigned char *)rows, n * sizeof(T))) return false;
  return line(wire, s, used + got);
}

static void list(bool wire, const char *const *states, int nStates) {
  char s[200];
  uint32_t first = nRun > RUNS ? nRun - RUNS : 0;
  for (uint32_t k = first; k < nRun; k++) {
    const Run &r = runs[k % RUNS];
    uint32_t gone = lost(r.fast, r.nFast, fastAt, FAST_N);
    if (gone == r.nFast) continue;
    int n = snprintf(s, sizeof(s), "REC RUN id=%lu n=%lu lost=%lu sens=%lu sens_lost=%lu ago_s=%.1f why=%s", (unsigned long)r.id, (unsigned long)r.nFast,
                     (unsigned long)gone, (unsigned long)r.nSlow, (unsigned long)lost(r.slow, r.nSlow, slowAt, SLOW_N), (millis() - r.atMs) / 1000.0, r.why);
    line(wire, s, n);
  }
  int n = snprintf(s, sizeof(s), "OK INV REC ver=%s ok=%d busy=%d cap=%lu states=", version(), fastBuf != nullptr, active, (unsigned long)FAST_N);
  for (int i = 0; i < nStates; i++) n += snprintf(s + n, sizeof(s) - n, i ? ",%s" : "%s", states[i]);
  line(wire, s, n);
}

static void err(bool wire, const char *msg) {
  char s[80];
  line(wire, s, snprintf(s, sizeof(s), "ERR INV REC %s", msg));
}

void command(const char *args, bool wire, const char *const *states, int nStates) {
  char sub[8] = "";
  unsigned long id = 0, from = 0, count = 0, step = 1;
  int k = sscanf(args, "%7s %lu %lu %lu %lu", sub, &id, &from, &count, &step);
  if (k < 1) return list(wire, states, nStates);
  bool slow = !strcmp(sub, "SENS");
  if ((strcmp(sub, "GET") && !slow) || k < 4 || !count || !step || step > 100 || (slow && step != 1))
    return err(wire, "usage: INV REC [GET <id> <from> <count> [step] | SENS <id> <from> <count>]");
  if (!fastBuf) return err(wire, "no PSRAM");
  if (active) return err(wire, "recording (disable first)");
  if (!id || id > nRun || nRun - id >= (unsigned long)RUNS) return err(wire, "no such run");
  const Run &r = runs[(id - 1) % RUNS];
  uint32_t start = slow ? r.slow : r.fast, n = slow ? r.nSlow : r.nFast;
  if (from < lost(start, n, slow ? slowAt : fastAt, slow ? SLOW_N : FAST_N)) return err(wire, "overwritten");
  count = min(count, (unsigned long)(wire ? MAX_WIRE : MAX_USB));
  uint32_t sent = 0;
  while (sent < count) {
    static Fast f[PER_LINE];
    static Slow w[PER_LINE];
    int rows = 0;
    uint32_t at = from + sent * step;
    for (; rows < PER_LINE && sent + rows < count && at + step <= n; rows++, at += step) {
      if (slow) {
        w[rows] = slowBuf[(start + at) % SLOW_N];
        continue;
      }
      int32_t m = 0;
      uint16_t age = 0, ctrl = 0;
      for (uint32_t i = 0; i < step; i++) {
        const Fast &q = fastBuf[(start + at + i) % FAST_N];
        m += q.m, age = max(age, q.age), ctrl = max(ctrl, q.ctrl);
      }
      f[rows] = fastBuf[(start + at + step - 1) % FAST_N];
      f[rows].m = m / (int32_t)step, f[rows].age = age, f[rows].ctrl = ctrl;
    }
    if (!rows) break;
    if (!(slow ? sendRows(wire, id, from + sent, w, rows) : sendRows(wire, id, from + sent * step, f, rows))) break;  // 送りきれない。続きは頼み直してもらう
    sent += rows;
  }
  char s[96];
  line(wire, s, snprintf(s, sizeof(s), "OK INV REC %s id=%lu from=%lu step=%lu n=%lu", sub, id, from, step, (unsigned long)sent));
}

}  // namespace rec
