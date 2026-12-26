// ESP-NOW の送信を、必ず 1 つずつにする。地上・台車の両方が使う。
// 前の送信の完了通知（0.7〜1.0 ms 後）より先に次を頼むことを続けると、数秒で送信だけが ESP_ERR_ESPNOW_NO_MEM のまま
// 止まり、戻らなくなる（2026-12-26 に実測。受信は動き続ける）。
#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <atomic>
#include "protocol.h"

namespace proto {

class Sender {
 public:
  std::atomic<uint32_t> errors{0}, failed{0}, stuck{0};  // 頼めなかった、相手に届かなかった、完了通知が来なかった回数

  // 前の送信が終わっていなければ、何もせず false。どのタスクから呼んでもよい
  bool send(const uint8_t *mac, const void *data, size_t len) {
    if (!free()) return false;
    uint32_t none = 0;
    if (!since.compare_exchange_strong(none, millis() | 1)) return false;
    if (esp_now_send(mac, (const uint8_t *)data, len) == ESP_OK) {
      row = 0;
      return true;
    }
    since = 0;
    errors++;
    row++;
    return false;
  }

  bool free() {
    uint32_t s = since;
    if (s && (int32_t)(millis() - s) > 200) {  // 完了通知が来なくなったときの保険
      if (since.compare_exchange_strong(s, 0)) stuck++;
    }
    return since == 0;
  }

  void onSent(esp_now_send_status_t status) {  // 完了通知から呼ぶ
    if (status != ESP_NOW_SEND_SUCCESS) failed++;
    since = 0;
  }

  bool broken() const { return row >= 20; }  // 続けて頼めない。restart() が必要

  // 無線を入れ直す。この後、esp_now_init() とコールバック・相手の登録をやり直す
  void restart() {
    uint8_t ch = 1;
    wifi_second_chan_t second;
    esp_wifi_get_channel(&ch, &second);
    esp_now_deinit();
    WiFi.mode(WIFI_OFF);  // esp_wifi_stop() → start() だけでは直らない
    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    since = 0;
    row = 0;
  }

 private:
  std::atomic<uint32_t> since{0};  // 送信を頼んだ時刻。0 = 空いている
  std::atomic<int> row{0};         // 続けて頼めなかった回数
};

}  // namespace proto
