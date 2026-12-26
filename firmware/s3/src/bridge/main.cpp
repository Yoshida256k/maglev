// 通信用（ESP32-S3 Super Mini）：操作アプリ（Bluetooth）と地上の S3（線でつなぐ）の中継ぎになる予定のボード
//   今は USB の通信確認だけ：1 秒ごとの表示・エコー・"ID"・"reboot"。無線は出さない
#include <Arduino.h>
#include "../common/board_info.h"

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // モニターを開いていなくても止まらないように
  delay(1500);
  printBoardInfo();
}

void loop() {
  static uint32_t lastReport = 0;
  serviceSerial(handleCommonCommand);
  if (millis() - lastReport >= 1000) {
    lastReport = millis();
    printHeartbeat();
  }
  delay(1);
}
