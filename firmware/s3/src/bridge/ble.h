// 操作アプリとの Bluetooth（BLE）。文字の行を、書き込み（アプリ → ここ）と通知（ここ → アプリ）でやり取りする
//   つながるのは同時に 1 台だけ。つないだら、まず "KEY <6 桁>" で暗証番号を送らせる。合うまでは何も通さない。終わるときは "BYE"
#pragma once
#include <Arduino.h>

namespace ble {

// 操作アプリ（app/web/js/transport.js）と同じ値にする
constexpr char SERVICE[] = "d7172212-1986-42ea-a468-e94b1ef72be9";
constexpr char RX[] = "d7172213-1986-42ea-a468-e94b1ef72be9";  // アプリ → ここ
constexpr char TX[] = "d7172214-1986-42ea-a468-e94b1ef72be9";  // ここ → アプリ

bool begin(const char *name);
void poll(void (*onLine)(const char *line), void (*onLost)());  // loop() から呼ぶ。onLost：暗証番号の合った相手が切れた
bool ready();                      // 暗証番号の合った相手がつながっている
void send(const char *line);       // 1 行送る（改行は付ける）。混んでいたら、その行ごと捨てる
void setKey(uint32_t key);         // 6 桁の数字
int rssi();                       // 操作アプリから届く電波の強さ [dBm]。分からなければ 0
void printStatus();

}  // namespace ble
