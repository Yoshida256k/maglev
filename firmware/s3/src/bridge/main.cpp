// 通信用（ESP32-S3 Super Mini）：操作アプリ（Bluetooth）と地上の S3（線でつなぐ）の中継ぎ
//   アプリの行をそのまま地上へ、地上の行をそのままアプリへ送る。合図（INV BEAT）も中継するだけで、自分では作らない。
//   途中のどこが切れても合図が途切れ、地上が台車を止めるようにするため
//   USB シリアル："KEY"（暗証番号を見る）・"KEY <6 桁>"（変える）・"BLE"（状態）・"ID"・"reboot"
//     "LINK USB"：試験用。地上の代わりに USB の先とやり取りする（"G> <行>" が地上へ行く分、"G< <行>" と送ると地上から来た分）
//     "RAW <文字>"：試験用。符号を付けずに、そのまま地上へ送る（化けた行を地上が捨てるかを確かめる）
//     "LINK UART"：いつもの状態（電源を入れ直すとこちらに戻る）
#include <Arduino.h>
#include <Preferences.h>
#include "../common/board_info.h"
#include "../common/status_led.h"
#include "ble.h"
#include "wire.h"

static const int PIN_RX = 4, PIN_TX = 5;  // 地上とつなぐ線。地上の TX1（D1）→ GPIO4、GPIO5 → 地上の RX0（D0）
static const uint32_t GROUND_MS = 2500;   // 地上は 1 秒ごとに何か送ってくる。これより静かなら、つながっていない

static bool viaUsb = false;
static uint32_t groundAt = 0;
static bool groundSeen = false;
static int told = -1;  // アプリに伝えた、地上とのつながり。-1 = まだ

// 1 行ずつ読む。長すぎる行は、欠けたまま使わずに捨てる
struct Lines {
  char buf[1024];
  size_t n = 0;
  bool over = false;
  bool read(Stream &s) {
    while (s.available()) {
      int c = s.read();
      if (c < 0) break;
      if (c == '\r') continue;
      if (c == '\n') {
        bool ok = !over;
        buf[n] = 0;
        n = 0;
        over = false;
        if (ok) return true;
      } else if (n < sizeof(buf) - 1) {
        buf[n++] = c;
      } else {
        over = true;
      }
    }
    return false;
  }
};
static Lines usb;
static wire::Reader uart;  // 地上から
static uint32_t wireDrop = 0;

static void toGround(const char *line) {
  if (viaUsb) Serial.printf("G> %s\n", line);
  else if (!wire::send(Serial1, line, strlen(line))) wireDrop++;
}

static void fromGround(const char *line) {
  groundAt = millis();
  groundSeen = true;
  if (!strncmp(line, "[ground] alive", 14) || !strncmp(line, "[ground] 1s", 11)) return;  // アプリが使わない定期の表示
  ble::send(line);
}

// アプリから届いた 1 行。運転に使うものだけを通す
static void fromApp(const char *line) {
  if (!*line) return;
  bool inv = !strncmp(line, "INV ", 4) && strncmp(line, "INV TEST", 8);
  if (inv || !strcmp(line, "ID")) return toGround(line);
  ble::send("ERR BRIDGE not allowed");
}

static void appLost() {
  toGround("INV BEAT LOST");  // 合図の途切れ（0.5 秒）を待たずに止め始める。USB から操作している分は止めない
}

static void saveKey(uint32_t k) {
  Preferences p;
  p.begin("maglev-bridge", false);
  p.putUInt("key", k);
  p.end();
  ble::setKey(k);
}

static uint32_t loadKey() {
  Preferences p;
  p.begin("maglev-bridge", false);
  uint32_t k = p.getUInt("key", 0);
  p.end();
  if (k < 100000 || k > 999999) saveKey(k = 100000 + esp_random() % 900000);  // 最初の起動で決める
  return k;
}

static void onUsb(const char *line) {
  unsigned long k;
  char extra;
  if (!strncmp(line, "G< ", 3)) {
    if (viaUsb) fromGround(line + 3);
  } else if (!strcmp(line, "KEY")) {
    Serial.printf("OK KEY %06lu\n", (unsigned long)loadKey());
  } else if (sscanf(line, "KEY %lu%c", &k, &extra) == 1) {
    if (k < 100000 || k > 999999) return (void)Serial.println("ERR KEY must be 100000-999999");
    saveKey(k);
    Serial.printf("OK KEY %06lu\n", k);
  } else if (!strncmp(line, "RAW ", 4)) {
    Serial1.printf("%s\n", line + 4);
    Serial.println("OK RAW");
  } else if (!strcmp(line, "BLE")) {
    ble::printStatus();
    Serial.printf("OK WIRE rx=%lu bad=%lu tx_drop=%lu\n", (unsigned long)uart.good, (unsigned long)uart.bad, (unsigned long)wireDrop);
  } else if (!strcmp(line, "LINK USB") || !strcmp(line, "LINK UART")) {
    viaUsb = line[6] == 'S';
    groundSeen = false;
    Serial.printf("OK %s\n", line);
  } else if (!handleCommonCommand(line)) {
    Serial.printf("echo: %.100s\n", line);
  }
}

static bool bleOk = false;

void setup() {
  led::begin();
  Serial.setRxBufferSize(4096);
  Serial.setTxBufferSize(4096);
  beginUsb();
  delay(1500);
  printBoardInfo();
  Serial1.setRxBufferSize(8192);
  Serial1.setTxBufferSize(1024);
  Serial1.begin(wire::BAUD, SERIAL_8N1, PIN_RX, PIN_TX);
  ble::setKey(loadKey());
  bleOk = ble::begin("MAGLEV");
  Serial.printf("[bridge] ble %s\n", bleOk ? "ready" : "FAILED");
}

void loop() {
  static uint32_t lastReport = 0;
  while (usb.read(Serial)) onUsb(usb.buf);
  while (uart.read(Serial1))
    if (!viaUsb) fromGround(uart.buf);
  ble::poll(fromApp, appLost);

  // 地上とつながっているかを、アプリに伝える
  bool ok = groundSeen && millis() - groundAt < GROUND_MS;
  if (!ble::ready()) told = -1;
  else if (told != ok) {
    told = ok;
    ble::send(ok ? "EVT BRIDGE GROUND 1" : "EVT BRIDGE GROUND 0");
  }
  static uint32_t chipAt = 0;
  if (millis() - chipAt >= 1000) {  // 自分のチップの温度を地上へ（画面に出すだけ）
    chipAt = millis();
    char s[24];
    float t = temperatureRead();
    snprintf(s, sizeof(s), "CHIP %.1f", t);
    if (!isnan(t) && !viaUsb) toGround(s);
  }
  static uint32_t rssiAt = 0;
  if (ble::ready() && millis() - rssiAt >= 1000) {  // 電波の強さ（画面に出すだけ）
    rssiAt = millis();
    char s[32];
    int r = ble::rssi();
    snprintf(s, sizeof(s), "EVT BRIDGE RSSI %d", r);
    if (r) ble::send(s);
  }

  if (!bleOk) led::show(led::RED);
  else if (!ok) led::show(led::YELLOW, led::SLOW);
  else if (!ble::ready()) led::show(led::BLUE, led::SLOW);
  else led::show(led::GREEN);

  if (!viaUsb && millis() - lastReport >= 1000) {
    lastReport = millis();
    printHeartbeat();
  }
  delay(1);
}
