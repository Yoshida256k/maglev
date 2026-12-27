// 両方の台で使う：起動時の情報表示と、USB シリアルのエコー（通信テスト用）
#pragma once
#include <Arduino.h>

void printBoardInfo();       // 役割・チップ・MAC・フラッシュ・PSRAM・空きメモリを表示
// 1 行受け取るたびに onLine(行) を呼び、false が返れば "echo: <行>" を返す。loop() から呼ぶ
void serviceSerial(bool (*onLine)(const char *line));
bool handleCommonCommand(const char *line);  // どの台でも共通: "ID"、"ch <1-13>"、"LED"、"LED TEST"、"reboot"
void printHeartbeat();       // "[role] alive ..." を表示（1 秒ごとに呼ぶ）
