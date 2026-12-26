// 両方の台で使う：起動時の情報表示と、USB シリアルのエコー（通信テスト用）
#pragma once
#include <Arduino.h>

void printBoardInfo();       // 役割・チップ・MAC・フラッシュ・PSRAM・空きメモリを表示
void serviceSerialEcho();    // 1 行受け取るたびに "echo: <行>" を返す。loop() から呼ぶ
void printHeartbeat();       // "[role] alive ..." を表示（1 秒ごとに呼ぶ）
