// 地上（Waveshare ESP32-S3-Nano）：3 相インバーターの運転と、台車との無線
//   inverter：INV コマンドと状態機械   motion：速度・位置の制御   radio：無線   params：パラメータ
//   pwm3：ハードに触る部分   pwm_probe：出力ピンの読み戻し
//   USB シリアル：1 秒ごとの表示・エコー・"ch <n>"・"reset"・"stats"・"reboot"・"INV ..."
#include <Arduino.h>
#include <esp_task_wdt.h>
#include "../common/board_info.h"
#include "inverter.h"
#include "radio.h"
#include "params.h"
#include "pwm3.h"

static bool onLine(const char *line) {
  return radio::handleLine(line) || inv::handleLine(line) || handleCommonCommand(line);
}

void setup() {
  pwm3::safePins();  // 必ず最初：SD = Low、全 IN = Low
  Serial.setTxBufferSize(4096);  // INV GET の全項目が一度に入る大きさ（標準の 256 では切れる）
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // モニターを開いていなくても止まらないように
  delay(1500);
  printBoardInfo();
  pwm3::loadLastCrash();
  pwm3::printLastCrash();
  prm::load();
  inv::begin();  // setup() はコア 1 で動くので、PWM の割り込みもコア 1。無線はコア 0
  radio::begin();

  // loop() が 500 ms 止まったら再起動する（PWM はその前に、100 ms で割り込みが止める）
  esp_task_wdt_config_t w = {500, 0, true};
  esp_task_wdt_reconfigure(&w);
  enableLoopWDT();
  inv::startControl();
}

void loop() {
  static uint32_t lastReport = 0;
  serviceSerial(onLine);
  radio::poll();
  inv::service();
  if (millis() - lastReport >= 1000) {
    lastReport = millis();
    printHeartbeat();
    radio::printSecond();
  }
  delay(1);
}
