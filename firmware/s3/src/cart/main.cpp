// 台車（ESP32-S3 Super Mini）：通信テスト
//   USB シリアル：起動情報・1 秒ごとの表示・エコー
//   ESP-NOW：地上の HELLO に HELLO_ACK を返し、PING を受けたら PONG としてすぐ返す
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include "../common/board_info.h"

static uint8_t groundMac[6];
static volatile bool helloSeen = false;  // 受信コールバックで立てる
static volatile bool peerAdded = false;
static uint32_t pongs = 0, pongErr = 0;  // 受信コールバックと loop() で共有（mux で守る）
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

static void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  if (proto::valid(data, len, proto::HELLO, sizeof(proto::Header))) {
    if (!helloSeen) {
      memcpy(groundMac, info->src_addr, 6);
      helloSeen = true;
    }
    return;
  }
  if (!peerAdded && proto::valid(data, len, proto::PING, sizeof(proto::Ping))) {
    // 台車だけ再起動したとき：地上は HELLO を止めて PING を送り続けているので、PING の送り主を地上として登録する
    if (!helloSeen) {
      memcpy(groundMac, info->src_addr, 6);
      helloSeen = true;
    }
    return;
  }
  if (peerAdded && proto::valid(data, len, proto::PING, sizeof(proto::Ping))) {
    proto::Ping p;
    memcpy(&p, data, sizeof(p));
    p.h.type = proto::PONG;
    bool ok = esp_now_send(info->src_addr, (const uint8_t *)&p, sizeof(p)) == ESP_OK;
    portENTER_CRITICAL(&mux);
    if (ok) pongs++;
    else pongErr++;
    portEXIT_CRITICAL(&mux);
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);
  delay(1500);
  printBoardInfo();

  WiFi.mode(WIFI_STA);
  esp_wifi_set_ps(WIFI_PS_NONE);
  if (esp_now_init() != ESP_OK) {
    Serial.println("[cart] esp_now_init failed");
    return;
  }
  esp_now_register_recv_cb(onRecv);
  Serial.printf("[cart] ESP-NOW ready, channel=%d. waiting for ground...\n", (int)WiFi.channel());
}

void loop() {
  static uint32_t lastReport = 0, lastAck = 0;
  serviceSerialEcho();

  if (helloSeen && !peerAdded) {
    esp_now_peer_info_t p = {};
    memcpy(p.peer_addr, groundMac, 6);
    p.channel = 0;
    p.ifidx = WIFI_IF_STA;
    if (esp_now_add_peer(&p) == ESP_OK || esp_now_is_peer_exist(groundMac)) {
      proto::setPeerRate(groundMac);
      peerAdded = true;
      Serial.printf("[cart] ground found: %02X:%02X:%02X:%02X:%02X:%02X\n", groundMac[0], groundMac[1],
                    groundMac[2], groundMac[3], groundMac[4], groundMac[5]);
    }
  }
  // 地上が再起動したときに備え、HELLO を受けている間は ACK を返す（0.5 秒に 1 回まで）
  if (peerAdded && helloSeen && millis() - lastAck >= 500) {
    lastAck = millis();
    helloSeen = false;
    proto::Header h{proto::VERSION, proto::HELLO_ACK};
    esp_now_send(groundMac, (const uint8_t *)&h, sizeof(h));
  }

  if (millis() - lastReport >= 1000) {
    lastReport = millis();
    printHeartbeat();
    portENTER_CRITICAL(&mux);
    uint32_t n = pongs, e = pongErr;
    pongs = 0;
    pongErr = 0;
    portEXIT_CRITICAL(&mux);
    Serial.printf("[cart] pong_sent=%lu pong_err=%lu (last 1s)\n", (unsigned long)n, (unsigned long)e);
  }
}
