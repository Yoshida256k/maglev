// ESP-NOW の送信を、必ず 1 つずつにする。地上・台車の両方が使う。
// 前の送信の完了通知（0.7〜1.0 ms 後）より先に次を頼むことを続けると、数秒で送信だけが ESP_ERR_ESPNOW_NO_MEM のまま
// 止まり、戻らなくなる（2026-12-26 に実測。受信は動き続ける）。
// 完了通知の関数が「終わってから」次を頼む。関数の途中で別のコアから頼むと、電波が混んでいるときに、次の完了通知が
// 来ないまま固まる（2026-12-27 に実測：混んだ電波で約 100 秒に 11 回 → 0 回）。そこで、無線の処理と同じコア 0 の、
// 無線（優先度 23）より低いタスクを通して知らせる。このタスクが動くのは、無線の処理が手を離した後になる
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
  using Result = std::atomic<int>;  // 0 = 結果待ち、1 = 届いた、-1 = 届かなかった
  std::atomic<uint32_t> errors{0}, failed{0}, stuck{0};  // 頼めなかった、相手に届かなかった、完了通知が来なかった回数

  // after：次を送れるようになったときに呼ぶ（なくてもよい）
  bool begin(void (*after)() = nullptr) {
    notify = after;
    return xTaskCreatePinnedToCore(doneTask, "txdone", 3072, this, 20, &done, 0) == pdPASS;
  }

  // 前の送信が終わっていなければ、何もせず false。どのタスクから呼んでもよい。result を渡すと、届いたかどうかが後で入る
  bool send(const uint8_t *mac, const void *data, size_t len, Result *result = nullptr) {
    if (!free()) return false;
    uint32_t none = 0;
    if (!since.compare_exchange_strong(none, millis() | 1)) return false;
    if (result) *result = 0;
    asker = result;  // 頼む前に入れておく（完了通知は、すぐに別のコアで来る）
    if (esp_now_send(mac, (const uint8_t *)data, len) == ESP_OK) {
      row = 0;
      return true;
    }
    asker = nullptr;
    since = 0;
    errors++;
    row++;
    return false;
  }

  bool free() {
    uint32_t s = since;
    if (s && (int32_t)(millis() - s) > HANG_MS && !hung.exchange(true)) stuck++;
    return since == 0;
  }

  void onSent(esp_now_send_status_t status) {  // 完了通知から呼ぶ
    bool ok = status == ESP_NOW_SEND_SUCCESS;
    if (!ok) failed++;
    tell(ok);
    if (done) xTaskNotifyGive(done);
  }

  bool broken() const { return hung || row >= 20; }  // 固まった、または続けて頼めない。restart() が必要

  // 無線を入れ直す。この後、esp_now_init() とコールバック・相手の登録をやり直す
  void restart() {
    uint8_t ch = 1;
    wifi_second_chan_t second;
    esp_wifi_get_channel(&ch, &second);
    esp_now_deinit();
    tell(false);  // 完了通知はもう来ない
    WiFi.mode(WIFI_OFF);  // esp_wifi_stop() → start() だけでは直らない
    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    since = 0;
    row = 0;
    hung = false;
  }

 private:
  // 完了通知は、相手に届かないときでも 10 ms、混んだ電波でも 30 ms 以内に来た（実測）。固まると、待っても戻らない
  static const int32_t HANG_MS = 100;

  void tell(bool ok) {
    if (Result *r = asker.exchange(nullptr)) *r = ok ? 1 : -1;
  }

  static void doneTask(void *self) {
    Sender *s = (Sender *)self;
    for (;;) {
      ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
      s->since = 0;
      if (s->notify) s->notify();
    }
  }

  TaskHandle_t done = nullptr;
  void (*notify)() = nullptr;
  std::atomic<bool> hung{false};
  std::atomic<Result *> asker{nullptr};  // 今の送信の結果を待っている所
  std::atomic<uint32_t> since{0};  // 送信を頼んだ時刻。0 = 空いている
  std::atomic<int> row{0};         // 続けて頼めなかった回数
};

}  // namespace proto
