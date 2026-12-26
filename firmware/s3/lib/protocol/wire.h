// 地上と通信用をつなぐ線（UART）の形。文字の 1 行ごとに、検査用の符号を付ける：<本文>*HH\n（HH は本文の CRC-8）
// ノイズで数字が化けた命令（SPEED 3 → SPEED 30 など）を実行しないため。合わない行は捨てる
#pragma once
#include <Arduino.h>

namespace wire {

constexpr uint32_t BAUD = 921600;
constexpr size_t MAX_LINE = 1024;

inline uint8_t crc(const char *s, size_t n) {
  uint8_t c = 0x5A;  // 空の行にも 0 でない符号が付くように
  while (n--) {
    c ^= (uint8_t)*s++;
    for (int i = 0; i < 8; i++) c = c & 0x80 ? (c << 1) ^ 0x07 : c << 1;
  }
  return c;
}

// 1 行を送る。送信待ちに入りきらなければ、待たずに捨てる（false）
inline bool send(HardwareSerial &u, const char *line, size_t n) {
  char tail[5];
  if ((size_t)u.availableForWrite() < n + 4) return false;
  snprintf(tail, sizeof(tail), "*%02X\n", crc(line, n));
  u.write((const uint8_t *)line, n);
  u.write((const uint8_t *)tail, 4);
  return true;
}

// 1 行ずつ受け取る。read() が true のとき、buf に本文（符号を除いたもの）がある
struct Reader {
  char buf[MAX_LINE + 4];
  size_t n = 0;
  uint32_t good = 0, bad = 0;
  bool over = false;
  bool read(HardwareSerial &u) {
    while (u.available()) {
      int c = u.read();
      if (c < 0) break;
      if (c != '\n') {
        if (n < sizeof(buf) - 1) buf[n++] = (char)c;
        else over = true;
        continue;
      }
      size_t len = n;
      bool ok = !over && len >= 3 && buf[len - 3] == '*';
      n = 0;
      over = false;
      if (ok) {
        char want[3];
        snprintf(want, sizeof(want), "%02X", crc(buf, len - 3));
        ok = buf[len - 2] == want[0] && buf[len - 1] == want[1];
      }
      if (!ok) {
        bad++;
        continue;
      }
      good++;
      buf[len - 3] = 0;
      return true;
    }
    return false;
  }
};

}  // namespace wire
