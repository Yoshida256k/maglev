// どの台でも使う：USB シリアルの開始と命令の受け取り、起動時の情報表示
#pragma once
#include <Arduino.h>

// USB シリアルを始める。Serial.begin() を直接呼ばず、これを使う（バッファの大きさを変えるなら、その後で呼ぶ）
void beginUsb();
void printBoardInfo();       // 役割・チップ・MAC・フラッシュ・PSRAM・空きメモリを表示
// 1 行受け取るたびに onLine(行) を呼び、false が返れば "echo: <行>" を返す。loop() から呼ぶ
void serviceSerial(bool (*onLine)(const char *line));
const char *version();       // プログラムの版（Git の番号。+ はコミットしていない変更あり）
bool handleCommonCommand(const char *line);  // どの台でも共通: "ID"、"ch <1-13>"、"LED"、"LED TEST"、"reboot"
void printHeartbeat();       // "[role] alive ..." を表示（1 秒ごとに呼ぶ）
