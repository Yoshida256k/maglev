// 地上（Waveshare ESP32-S3-Nano）：通信テスト
//   USB シリアル：起動情報・1 秒ごとの表示・エコー
//   ESP-NOW：台車を探し（HELLO）、見つけたら PING を 1 kHz で送って往復時間と取りこぼしを 1 秒ごとに表示
//     前の PING の送信（相手の受信確認まで）が終わっていなければ、その回は送らずに skip として数える。
//     こうしないと送信の待ち行列が詰まり、待ち時間が往復時間に混ざる
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include "../common/board_info.h"

static const uint8_t BCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
static const uint32_t PING_PERIOD_US = 1000;  // 1 kHz

static uint8_t peerMac[6];
static volatile bool peerFound = false;  // 受信コールバックで立てる
static volatile bool inFlight = false;   // PING を送ってから、送信完了の通知が来るまで true
static volatile uint32_t txFail = 0;     // 相手の受信確認が取れなかった送信の数（1 秒ごとに 0 に戻す）
static bool peerAdded = false;

struct Stats {
  uint32_t recv, sumRtt, minRtt, maxRtt, over2ms, over5ms;
};
static Stats win;                 // 1 秒ごとに読み出して 0 に戻す
static uint32_t totalRecv = 0;    // 受信コールバックだけが書く
static volatile uint32_t lastPongMs = 0;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

static void resetWin() { win = Stats{0, 0, UINT32_MAX, 0, 0, 0}; }

static void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  uint32_t now = micros();
  if (proto::valid(data, len, proto::HELLO_ACK, sizeof(proto::Header))) {
    if (!peerFound) {
      memcpy(peerMac, info->src_addr, 6);
      peerFound = true;
    }
    return;
  }
  if (proto::valid(data, len, proto::PONG, sizeof(proto::Ping))) {
    const proto::Ping *p = reinterpret_cast<const proto::Ping *>(data);
    uint32_t rtt = now - p->t_send_us;
    portENTER_CRITICAL(&mux);
    lastPongMs = millis();
    win.recv++;
    totalRecv++;
    win.sumRtt += rtt;
    if (rtt < win.minRtt) win.minRtt = rtt;
    if (rtt > win.maxRtt) win.maxRtt = rtt;
    if (rtt > 2000) win.over2ms++;
    if (rtt > 5000) win.over5ms++;
    portEXIT_CRITICAL(&mux);
  }
}

static void onSent(const esp_now_send_info_t *info, esp_now_send_status_t status) {
  if (status != ESP_NOW_SEND_SUCCESS) txFail = txFail + 1;
  inFlight = false;
}

static bool addPeer(const uint8_t *mac) {
  esp_now_peer_info_t p = {};
  memcpy(p.peer_addr, mac, 6);
  p.channel = 0;  // 今のチャンネル
  p.ifidx = WIFI_IF_STA;
  p.encrypt = false;
  return esp_now_add_peer(&p) == ESP_OK;
}

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // モニターを開いていなくても止まらないように
  delay(1500);
  printBoardInfo();

  WiFi.mode(WIFI_STA);
  esp_wifi_set_ps(WIFI_PS_NONE);  // 省電力を切る（受信の遅れを減らす）
  if (esp_now_init() != ESP_OK) {
    Serial.println("[ground] esp_now_init failed");
    return;
  }
  esp_now_register_recv_cb(onRecv);
  esp_now_register_send_cb(onSent);
  addPeer(BCAST);
  resetWin();
  Serial.printf("[ground] ESP-NOW ready, channel=%d. searching cart...\n", (int)WiFi.channel());
}

void loop() {
  static uint32_t lastHello = 0, lastReport = 0, nextPing = 0, seq = 0;
  static uint32_t sentWin = 0, sendErrWin = 0, skipWin = 0, totalSent = 0;
  uint32_t nowMs = millis();
  serviceSerialEcho();

  if (!peerAdded) {
    if (peerFound) {
      peerAdded = addPeer(peerMac);
      if (peerAdded) proto::setPeerRate(peerMac);
      Serial.printf("[ground] cart found: %02X:%02X:%02X:%02X:%02X:%02X\n", peerMac[0], peerMac[1],
                    peerMac[2], peerMac[3], peerMac[4], peerMac[5]);
      nextPing = micros();
    } else if (nowMs - lastHello >= 500) {
      lastHello = nowMs;
      proto::Header h{proto::VERSION, proto::HELLO};
      esp_now_send(BCAST, (const uint8_t *)&h, sizeof(h));
    }
  } else {
    // 台車からの返事が 2 秒ないとき（台車の再起動など）は、HELLO も送って呼びかける
    if (nowMs - lastPongMs > 2000 && nowMs - lastHello >= 500) {
      lastHello = nowMs;
      proto::Header h{proto::VERSION, proto::HELLO};
      esp_now_send(BCAST, (const uint8_t *)&h, sizeof(h));
    }
    uint32_t nowUs = micros();
    if ((int32_t)(nowUs - nextPing) >= 0) {
      nextPing += PING_PERIOD_US;
      if ((int32_t)(nowUs - nextPing) > 10000) nextPing = nowUs;  // 大きく遅れたら追いかけない
      if (inFlight) {
        skipWin++;
      } else {
        inFlight = true;
        proto::Ping p{{proto::VERSION, proto::PING}, seq++, micros()};
        if (esp_now_send(peerMac, (const uint8_t *)&p, sizeof(p)) == ESP_OK) {
          sentWin++;
          totalSent++;
        } else {
          inFlight = false;
          sendErrWin++;
        }
      }
    }
  }

  if (nowMs - lastReport >= 1000) {
    lastReport = nowMs;
    printHeartbeat();
    if (peerAdded) {
      Stats s;
      uint32_t tr;
      portENTER_CRITICAL(&mux);
      s = win;
      tr = totalRecv;
      resetWin();
      portEXIT_CRITICAL(&mux);
      uint32_t avg = s.recv ? s.sumRtt / s.recv : 0;
      int32_t lost = (int32_t)sentWin - (int32_t)s.recv;
      uint32_t tf = txFail;
      txFail = 0;
      Serial.printf("[ground] espnow sent=%lu recv=%lu lost=%ld skip=%lu send_err=%lu tx_fail=%lu rtt_us avg=%lu "
                    "min=%lu max=%lu >2ms=%lu >5ms=%lu total_sent=%lu total_recv=%lu\n",
                    (unsigned long)sentWin, (unsigned long)s.recv, (long)lost, (unsigned long)skipWin,
                    (unsigned long)sendErrWin, (unsigned long)tf,
                    (unsigned long)avg, (unsigned long)(s.recv ? s.minRtt : 0), (unsigned long)s.maxRtt,
                    (unsigned long)s.over2ms, (unsigned long)s.over5ms, (unsigned long)totalSent,
                    (unsigned long)tr);
      sentWin = sendErrWin = skipWin = 0;
    }
  }
}
