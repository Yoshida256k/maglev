#include "ble.h"
#include <BLE.h>
#include <freertos/stream_buffer.h>
#include <atomic>

namespace ble {

static const uint32_t AUTH_MS = 5000;     // つないでから暗証番号が届くまで
static const int TRY_MAX = 5;             // 続けて間違えたら、しばらく受け付けない
static const uint32_t LOCK_MS = 30000;
static const size_t CHUNK = 244;          // 1 回の通知の大きさ（電波の 1 パケットにちょうど入る）

static BLEServer server;
static BLECharacteristic tx;
static StreamBufferHandle_t rxBuf, txBuf;

// Bluetooth の処理（別のタスク）が書き、loop() が読む
static std::atomic<int> conn{-1};         // つながっている相手。-1 = なし
static std::atomic<uint32_t> gen{0};      // つながる・切れるたびに増える
static std::atomic<uint32_t> overflow{0};

static bool authed = false;
static uint32_t key = 0, connAt = 0, lockAt = 0;
static int tries = 0;
static uint32_t txDrop = 0, txRetry = 0, sent = 0, received = 0;

bool begin(const char *name) {
  rxBuf = xStreamBufferCreate(2048, 1);
  txBuf = xStreamBufferCreate(8192, 1);
  if (!rxBuf || !txBuf || !BLE.begin(name)) return false;
  server = BLE.createServer();
  server.advertiseOnDisconnect(true);
  server.onConnect([](BLEServer &s, const BLEConnInfo &c) {
    int none = -1;
    if (!conn.compare_exchange_strong(none, c.getHandle())) {  // 2 台目は断る
      s.disconnect(c.getHandle());
      return;
    }
    gen++;
  });
  server.onDisconnect([](BLEServer &, const BLEConnInfo &c, uint8_t) {
    int me = c.getHandle();
    if (conn.compare_exchange_strong(me, -1)) gen++;
  });
  BLEService svc = server.createService(SERVICE);
  BLECharacteristic rx = svc.createCharacteristic(RX, BLEProperty::Write | BLEProperty::WriteNR, BLEPermission::WriteOpen);
  tx = svc.createCharacteristic(TX, BLEProperty::Notify, BLEPermission::None);
  if (!rx || !tx) return false;
  rx.onWrite([](BLECharacteristic &chr, const BLEConnInfo &c) {
    if (c.getHandle() != conn) return;
    size_t n = 0;
    const uint8_t *d = chr.getValue(&n);
    if (xStreamBufferSpacesAvailable(rxBuf) < n || xStreamBufferSend(rxBuf, d, n, 0) != n) overflow++;
  });
  if (!server.start()) return false;
  BLEAdvertising adv = BLE.getAdvertising();
  adv.addServiceUUID(SERVICE);
  adv.setName(name);
  adv.setScanResponse(false);  // 名前も最初のパケットに入れる（31 バイトに収まる）
  return (bool)adv.start();
}

bool ready() { return authed; }
void setKey(uint32_t k) { key = k; }

static void put(const char *line) {
  char s[1026];
  size_t n = strlcpy(s, line, sizeof(s) - 1);
  if (n > sizeof(s) - 2) n = sizeof(s) - 2;
  s[n++] = '\n';
  if (xStreamBufferSpacesAvailable(txBuf) < n) {
    txDrop++;
    return;
  }
  xStreamBufferSend(txBuf, s, n, 0);
}

void send(const char *line) {
  if (authed) put(line);
}

// たまっている分を送る。混んでいて送れなければ、同じ分を次の回に送り直す
static uint8_t chunk[CHUNK];
static size_t chunkN = 0;
static void pump() {
  for (int i = 0; i < 8; i++) {
    int h = conn;
    if (h < 0 || !tx.isSubscribed(h)) return;
    if (!chunkN) {
      size_t mtu = server.getPeerMTU(h), lim = mtu > 23 ? min(mtu - 3, CHUNK) : 20;
      chunkN = xStreamBufferReceive(txBuf, chunk, lim, 0);
      if (!chunkN) return;
    }
    if (!tx.notify(h, chunk, chunkN)) {
      txRetry++;
      return;
    }
    sent += chunkN;
    chunkN = 0;
  }
}

static void drop() {
  int h = conn;
  if (h >= 0) server.disconnect(h);
}

// 暗証番号が合うまでの 1 行
static void auth(const char *line) {
  uint32_t k = 0;
  char extra;
  if (!*line) return;
  if (tries >= TRY_MAX && millis() - lockAt < LOCK_MS) {
    put("ERR KEY locked");
  } else if (sscanf(line, "KEY %6lu%c", (unsigned long *)&k, &extra) == 1 && strlen(line) == 10 && k == key) {
    tries = 0;
    authed = true;
    put("OK KEY");
    Serial.println("[bridge] app connected");
    return;
  } else {
    if (tries >= TRY_MAX) tries = 0;
    tries++;
    lockAt = millis();
    put("ERR KEY wrong");
    Serial.printf("[bridge] wrong key (%d)\n", tries);
  }
  connAt = millis() - AUTH_MS + 300;  // 返事が届くころに切る
}

void poll(void (*onLine)(const char *), void (*onLost)()) {
  static uint32_t seen = 0;
  static char buf[128];
  static size_t n = 0;
  static bool tooLong = false, tuned = false;

  uint32_t g = gen;
  if (g != seen) {  // つながった、または切れた。前の相手の分は全部捨てる
    seen = g;
    bool was = authed;
    authed = false;
    n = chunkN = 0;
    tooLong = tuned = false;
    connAt = millis();
    xStreamBufferReset(txBuf);
    if (conn < 0) xStreamBufferReset(rxBuf);
    if (was) {
      Serial.println("[bridge] app disconnected");
      onLost();
    }
  }
  if (conn < 0) return;
  if (!tuned && millis() - connAt > 300) {  // 遅れを小さくするため、15〜30 ms の間隔を頼む（決めるのは相手）
    tuned = true;
    server.updateConnParams(conn, {12, 24, 0, 200});
  }
  if (!authed && millis() - connAt > AUTH_MS) {
    connAt = millis();
    drop();
  }
  if (overflow.exchange(0)) {  // 行が欠けた。途中から続けると別の命令になりかねないので、切ってやり直させる
    Serial.println("[bridge] rx overflow");
    return drop();
  }
  char c;
  while (gen == seen && xStreamBufferReceive(rxBuf, &c, 1, 0)) {
    received++;
    if (c == '\r') continue;
    if (c != '\n') {
      if (n < sizeof(buf) - 1) buf[n++] = c;
      else tooLong = true;
      continue;
    }
    buf[n] = 0;
    n = 0;
    if (tooLong) {
      tooLong = false;
      put("ERR BRIDGE line too long");
    } else if (authed && (!strcmp(buf, "BYE") || !strncmp(buf, "KEY ", 4))) {
      // 終わりの合図。または、電波がつながったまま画面を開き直した（Windows などは、切った後も数秒つながっている）
      authed = false;
      connAt = millis();
      Serial.println("[bridge] app closed");
      onLost();
      if (buf[0] == 'K') auth(buf);
      else drop();
    } else if (authed) {
      onLine(buf);
    } else {
      auth(buf);
    }
  }
  pump();
}

int rssi() {
  int h = conn;
  if (h < 0) return 0;
  BLEConnInfo i = server.getConnInfo(h);
  return i ? i.getRSSI() : 0;
}

void printStatus() {
  int h = conn;
  BLEConnInfo i = h >= 0 ? server.getConnInfo(h) : BLEConnInfo();
  Serial.printf("OK BLE conn=%d auth=%d mtu=%u interval_ms=%.2f tx=%lu rx=%lu tx_drop=%lu tx_retry=%lu\n", h >= 0, authed,
                h >= 0 ? server.getPeerMTU(h) : 0, h >= 0 && i ? i.getInterval() * 1.25 : 0, (unsigned long)sent,
                (unsigned long)received, (unsigned long)txDrop, (unsigned long)txRetry);
}

}  // namespace ble
