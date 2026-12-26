// 台車（ESP32-S3 Super Mini）
//   1 kHz で TELEMETRY（位置・速度・時刻）を地上へ送る。センサーはまだないので、位置は「決まっていない」とする
//   SIM 1 で走行を模擬し、その位置と速度を送る（sim.cpp）
//   PING には台車の時刻を足して PONG を返す（地上が 2 台の時計を合わせるため）
//   USB シリアル：1 秒ごとの表示・エコー・"ch <n>"・"reboot"・"SIM ..."
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include <atomic>
#include "../common/board_info.h"
#include "sim.h"

static uint8_t groundMac[6];
static volatile bool helloSeen = false;  // 受信コールバックで立てる
static volatile bool peerAdded = false;

// 送信を頼んでから完了通知が来るまでの数。0 でなければ TELEMETRY は見送り、古い値を待ち行列にためない
static std::atomic<int> pending{0};
static std::atomic<uint32_t> teleSent{0}, teleSkip{0}, sendErr{0}, txFail{0}, stuck{0};

static bool sendTracked(const void *data, size_t len) {
  pending++;
  if (esp_now_send(groundMac, (const uint8_t *)data, len) == ESP_OK) return true;
  pending--;
  sendErr++;
  return false;
}

static void onSent(const esp_now_send_info_t *, esp_now_send_status_t status) {
  if (status != ESP_NOW_SEND_SUCCESS) txFail++;
  if (pending > 0) pending--;
}

static void rememberGround(const uint8_t *mac) {
  if (helloSeen) return;
  memcpy(groundMac, mac, 6);
  helloSeen = true;
}

static volatile uint32_t lastHeardMs = 0;  // 地上から最後に受けた時刻

static void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  uint32_t now = micros();
  if (len >= (int)sizeof(proto::Header) && data[0] == proto::VERSION) lastHeardMs = millis();
  if (proto::valid(data, len, proto::HELLO, sizeof(proto::Header))) {
    rememberGround(info->src_addr);
  } else if (proto::valid(data, len, proto::PING, sizeof(proto::Ping))) {
    if (!peerAdded) {  // 台車だけ再起動したとき：PING の送り主を地上として登録する
      rememberGround(info->src_addr);
      return;
    }
    proto::Ping p;
    memcpy(&p, data, sizeof(p));
    p.h.type = proto::PONG;
    p.t_cart_us = now;
    sendTracked(&p, sizeof(p));
  } else if (proto::valid(data, len, proto::SIM_DRIVE, sizeof(proto::SimDrive))) {
    proto::SimDrive d;
    memcpy(&d, data, sizeof(d));
    sim::onDrive(d);
  }
}

static void telemetryTask(void *) {
  uint32_t seq = 0;
  int stuckMs = 0;
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    vTaskDelayUntil(&wake, pdMS_TO_TICKS(1));  // FreeRTOS の 1 tick = 1 ms
    sim::step();
    if (!peerAdded || sim::muted()) continue;
    if (pending > 0) {
      teleSkip++;
      if (++stuckMs >= 200) {  // 完了通知が来なくなったときの保険
        pending = 0;
        stuck++;
        stuckMs = 0;
      }
      continue;
    }
    stuckMs = 0;
    uint32_t now = micros();
    proto::Telemetry t{{proto::VERSION, proto::TELEMETRY}, seq, now, 0, 0, 0, 0};
    sim::fill(t);
    if (sendTracked(&t, sizeof(t))) {
      seq++;
      teleSent++;
    }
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
  esp_now_register_send_cb(onSent);
  // 無線の処理はコア 0。送信タスクはコア 1 で、loop()（表示）より優先する
  xTaskCreatePinnedToCore(telemetryTask, "telemetry", 4096, nullptr, 5, nullptr, 1);
  Serial.printf("[cart] ESP-NOW ready, channel=%d. waiting for ground...\n", (int)WiFi.channel());
}

void loop() {
  static uint32_t lastReport = 0, lastAck = 0;
  serviceSerial([](const char *line) { return sim::handleLine(line) || handleCommonCommand(line); });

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
  // 地上の声が 2 秒聞こえなければ、チャンネルを替えて探す（台車は再起動すると 1 に戻るため）。HELLO は 0.5 秒ごと
  static uint32_t lastHop = 0;
  if (millis() - lastHeardMs > 2000 && millis() - lastHop > 700) {
    static const uint8_t CHANNELS[] = {1, 6, 11};
    static int k = 0;
    lastHop = millis();
    k = (k + 1) % 3;
    esp_wifi_set_channel(CHANNELS[k], WIFI_SECOND_CHAN_NONE);
  }
  // 地上が再起動したときに備え、HELLO を受けている間は ACK を返す（0.5 秒に 1 回まで）
  if (peerAdded && helloSeen && millis() - lastAck >= 500) {
    lastAck = millis();
    helloSeen = false;
    proto::Header h{proto::VERSION, proto::HELLO_ACK};
    sendTracked(&h, sizeof(h));
  }

  if (millis() - lastReport >= 1000) {
    lastReport = millis();
    printHeartbeat();
    Serial.printf("[cart] tele sent=%lu skip=%lu send_err=%lu tx_fail=%lu stuck=%lu\n",
                  (unsigned long)teleSent.exchange(0), (unsigned long)teleSkip.exchange(0),
                  (unsigned long)sendErr.exchange(0), (unsigned long)txFail.exchange(0),
                  (unsigned long)stuck.exchange(0));
  }
  delay(1);
}
