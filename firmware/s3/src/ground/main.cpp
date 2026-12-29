// 地上（Waveshare ESP32-S3-Nano）：3 相インバーターの運転と、台車との無線
//   inverter：INV コマンドと状態機械   motion：速度・位置の制御   radio：無線   params：パラメータ
//   ina：母線の電流・電圧の測定   pwm3：ハードに触る部分   pwm_probe：出力ピンの読み戻し
//   console：表示と命令の出入口（USB と、通信用の S3 への線）
//   USB シリアル：1 秒ごとの表示・エコー・"ch <n>"・"reset"・"stats"・"reboot"・"UART"・"INV ..."
//   線（通信用の S3）からは、"ID"・"INV ..."（TEST を除く）・"CHIP <℃>"（通信用のチップの温度）だけを受け付ける
#include <Arduino.h>
#include <esp_task_wdt.h>
#include "../common/board_info.h"
#include "../common/status_led.h"
#include "console.h"
#include "ina.h"
#include "inverter.h"
#include "radio.h"
#include "params.h"
#include "pwm3.h"
#include "rec.h"

static bool onLine(const char *line) {
  if (!strcmp(line, "UART")) return console::printStatus(), true;
  return radio::handleLine(line) || inv::handleLine(line) || handleCommonCommand(line);
}

static void onWire(const char *line) {
  float c;
  if (!strcmp(line, "ID")) out.println("OK ID MAGLEV-ground");
  else if (sscanf(line, "CHIP %f", &c) == 1) inv::bridgeChip(c);
  else if (strncmp(line, "INV TEST", 8)) inv::handleLine(line, true);
}

void setup() {
  pwm3::safePins();  // 必ず最初：SD = Low、全 IN = Low
  led::begin();
  Serial.setTxBufferSize(4096);  // INV GET の全項目が一度に入る大きさ（標準の 256 では切れる）
  beginUsb();
  console::begin();
  delay(1500);
  printBoardInfo();
  pwm3::loadLastCrash();
  pwm3::printLastCrash();
  prm::load();
  rec::begin();
  inv::begin();  // setup() はコア 1 で動くので、PWM の割り込みもコア 1。無線はコア 0
  radio::begin();
  ina::begin();  // 付いていなくても動く

  // loop() が 500 ms 止まったら再起動する（PWM はその前に、100 ms で割り込みが止める）
  esp_task_wdt_config_t w = {500, 0, true};
  esp_task_wdt_reconfigure(&w);
  enableLoopWDT();
  inv::startControl();
}

void loop() {
  static uint32_t lastReport = 0;
  serviceSerial(onLine);
  console::poll(onWire);
  radio::poll();
  inv::service();
  if (millis() - lastReport >= 1000) {
    lastReport = millis();
    printHeartbeat();
    console::alive();
    radio::printSecond();
  }
  delay(1);
}
