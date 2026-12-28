// 地上の表示と命令の出入口。USB と、通信用の S3 への線（UART）の両方に同じものを出す
#pragma once
#include <Arduino.h>

namespace console {

// ---- ピン（変えるのはここだけ） ----
constexpr int PIN_RX = 44;  // 基板の印字は RX0（D0）。通信用の GPIO5 から
constexpr int PIN_TX = 43;  // 基板の印字は TX1（D1）。通信用の GPIO4 へ

void begin();                             // Serial.begin() の後に呼ぶ
void poll(void (*onLine)(const char *));  // 線から届いた行を渡す。loop() から呼ぶ
void alive();                             // 線がつながっていることを知らせる。1 秒ごとに呼ぶ
void printStatus();                       // "UART" コマンド

}  // namespace console

// アプリに見せる表示は、Serial ではなく out に書く（loop() からだけ）
extern Print &out;
