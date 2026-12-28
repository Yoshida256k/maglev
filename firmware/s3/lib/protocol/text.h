// 文字（TEXT）を、相手に届くまで送り直す。地上・台車の両方が使う。
// 長いパケットだけが続けて届かないことがある（2026-12-28 に実測：222 バイトはほぼ全部失敗、同じときに 15 バイトは失敗 0）。
// そこで、必要な長さだけを送り、届いたことを完了通知で確かめる。届かなければ、少し空けて送り直す。
// 届いたのに完了通知だけが失敗することもあるので、受け手は同じ番号を捨てる（同じ命令を 2 回実行しない）
#pragma once
#include "sender.h"

namespace proto {

class TextSender {
 public:
  std::atomic<uint32_t> retries{0}, lost{0};  // 送り直した、諦めた回数
  enum Turn { IDLE, SENT, WAIT };             // 今は送らない、1 回送った、送りたいが前の送信が終わっていない

  bool begin() {
    nextId = esp_random();  // 再起動の後に、前と同じ番号から始めない
    return (q = xQueueCreate(8, sizeof(Text)));
  }

  // 送信待ちに入れる。いっぱいなら false。呼ぶのは 1 つのタスクだけ
  bool push(const char *s) {
    Text t = {{VERSION, TEXT}, nextId++, {}};
    strlcpy(t.s, s, sizeof(t.s));
    return q && xQueueSend(q, &t, 0);
  }

  bool busy() const { return q && uxQueueMessagesWaiting(q); }  // まだ届いていないものがある

  // 1 ms ごとに呼ぶ。諦めたら onLost(文字) を呼ぶ
  template <class F>
  Turn poll(Sender &tx, const uint8_t *mac, F onLost) {
    uint32_t now = millis();
    if (!have) {
      if (!q || !xQueuePeek(q, &t, 0)) return IDLE;  // 終わるまで、待ちの列に残しておく
      have = true;
      inAir = false;
      first = next = now;
    }
    if (inAir) {
      int r = result;
      if (!r) return IDLE;
      inAir = false;
      if (r > 0) return finish(), IDLE;
      retries++;
      next = now + GAP_MS;
    }
    if (now - first >= GIVE_UP_MS) {
      lost++;
      finish();
      onLost(t.s);
      return IDLE;
    }
    if ((int32_t)(now - next) < 0) return IDLE;
    if (!tx.send(mac, &t, textSize(t), &result)) return WAIT;
    inAir = true;
    return SENT;
  }

 private:
  static const uint32_t GAP_MS = 15;        // 送り直すまでの間。この間に、ほかのデータを送る
  static const uint32_t GIVE_UP_MS = 1000;  // これより長く届かなければ諦める

  void finish() {
    Text done;
    xQueueReceive(q, &done, 0);
    have = false;
  }

  QueueHandle_t q = nullptr;
  uint32_t nextId = 0, first = 0, next = 0;
  bool have = false, inAir = false;
  Text t = {};
  Sender::Result result{0};
};

class TextReceiver {
 public:
  std::atomic<uint32_t> dup{0};  // 同じ番号を捨てた回数

  bool begin() { return (q = xQueueCreate(8, sizeof(Text))); }

  // 受信コールバックから呼ぶ。TEXT でなければ false
  bool onRecv(const uint8_t *data, int len) {
    static Text t;
    if (!getText(data, len, t)) return false;
    if (any && t.id == lastId) {
      dup++;
    } else if (q && xQueueSend(q, &t, 0)) {
      lastId = t.id;
      any = true;
    }
    return true;
  }

  bool pop(Text &t) { return q && xQueueReceive(q, &t, 0); }

 private:
  QueueHandle_t q = nullptr;
  uint32_t lastId = 0;
  bool any = false;
};

}  // namespace proto
