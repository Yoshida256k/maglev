// 地上（Waveshare ESP32-S3-Nano）：無線の片道テストと、3 相インバーターの運転（INV コマンド。inverter.cpp）
//   台車の TELEMETRY（1 kHz）を受け、片道の遅れ・受信の間隔・取りこぼしを集計する
//   片道の遅れは、10 回/秒の PING で 2 台の時計の差を求めて計算する（行きと帰りの遅れが同じという仮定つき）
//   USB シリアル：1 秒ごとの表示・エコー・"ch <n>"・"reset"（集計を 0 に）・"stats"（集計を表示）・"reboot"
#include <Arduino.h>
#include <WiFi.h>
#include <esp_task_wdt.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include "../common/board_info.h"
#include "inverter.h"
#include "params.h"
#include "pwm3.h"

static const uint8_t BCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
static const uint32_t PING_PERIOD_MS = 100;

static uint8_t peerMac[6];
static volatile bool peerFound = false;  // 受信コールバックで立てる
static bool peerAdded = false;
static volatile uint32_t lastPongMs = 0;

// ---- 集計。受信コールバック（コア 0）が書き、loop()（コア 1）が読む。mux で守る ----
static const int HIST_US = 50, HIST_N = 600;  // 片道の遅れ：50 µs 刻み、30 ms まで
struct Stats {
  uint32_t recv, lost, dup;
  uint32_t gapMax, gap5, gap10, gap20, gap50;  // 受信の間隔 [µs] と、5/10/20/50 ms を超えた回数
  uint32_t latN;
  int64_t latSum;
  int32_t latMin, latMax;
};
static const Stats ZERO = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, INT32_MAX, INT32_MIN};
static Stats win = ZERO, total = ZERO;  // 1 秒ごと / "reset" から
static uint32_t hist[HIST_N + 1];       // 最後の 1 つは 30 ms 以上
static bool haveLast = false;
static uint32_t lastSeq = 0, lastRxUs = 0;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

// ---- 時計合わせ：最近の PING のうち、往復が最短だったものを使う（受信コールバックだけが触る） ----
static const int SYNC_N = 16;
static uint32_t syncRtt[SYNC_N];
static int32_t syncOfs[SYNC_N];  // 地上の micros() − 台車の micros()
static int syncCount = 0, syncPos = 0;
static volatile int32_t clockOfs = 0;
static volatile uint32_t bestRtt = 0;
static volatile bool synced = false;

static void onPong(const proto::Ping &p, uint32_t now) {
  uint32_t rtt = now - p.t_send_us;
  syncRtt[syncPos] = rtt;
  syncOfs[syncPos] = (int32_t)(p.t_send_us + rtt / 2 - p.t_cart_us);
  syncPos = (syncPos + 1) % SYNC_N;
  if (syncCount < SYNC_N) syncCount++;
  int b = 0;
  for (int i = 1; i < syncCount; i++)
    if (syncRtt[i] < syncRtt[b]) b = i;
  clockOfs = syncOfs[b];
  bestRtt = syncRtt[b];
  synced = syncCount >= SYNC_N / 2;
  lastPongMs = millis();
}

static void addTo(Stats &s, uint32_t gap, bool haveGap, uint32_t lost, int32_t lat, bool haveLat) {
  s.recv++;
  s.lost += lost;
  if (haveGap) {
    if (gap > s.gapMax) s.gapMax = gap;
    if (gap > 5000) s.gap5++;
    if (gap > 10000) s.gap10++;
    if (gap > 20000) s.gap20++;
    if (gap > 50000) s.gap50++;
  }
  if (haveLat) {
    s.latN++;
    s.latSum += lat;
    if (lat < s.latMin) s.latMin = lat;
    if (lat > s.latMax) s.latMax = lat;
  }
}

static void onTelemetry(const proto::Telemetry &t, uint32_t now) {
  bool haveLat = synced;
  int32_t lat = (int32_t)(now - (t.t_us + (uint32_t)clockOfs));
  if (haveLat && (lat < -100000 || lat > 1000000)) {  // 台車が再起動して時計が変わった
    synced = haveLat = false;
    syncCount = syncPos = 0;
  }
  portENTER_CRITICAL(&mux);
  uint32_t lost = 0;
  bool haveGap = haveLast;
  if (haveLast) {
    int32_t d = (int32_t)(t.seq - lastSeq);
    if (d == 0) {
      win.dup++;
      total.dup++;
      portEXIT_CRITICAL(&mux);
      return;
    }
    if (d > 0) lost = d - 1;
    else haveGap = false;  // 番号が戻った = 台車の再起動
  }
  uint32_t gap = now - lastRxUs;
  addTo(win, gap, haveGap, lost, lat, haveLat);
  addTo(total, gap, haveGap, lost, lat, haveLat);
  if (haveLat) {
    int i = lat < 0 ? 0 : lat / HIST_US;
    hist[i > HIST_N ? HIST_N : i]++;
  }
  lastSeq = t.seq;
  lastRxUs = now;
  haveLast = true;
  portEXIT_CRITICAL(&mux);
}

static void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  uint32_t now = micros();
  if (proto::valid(data, len, proto::TELEMETRY, sizeof(proto::Telemetry))) {
    proto::Telemetry t;
    memcpy(&t, data, sizeof(t));
    onTelemetry(t, now);
  } else if (proto::valid(data, len, proto::PONG, sizeof(proto::Ping))) {
    proto::Ping p;
    memcpy(&p, data, sizeof(p));
    onPong(p, now);
  } else if (proto::valid(data, len, proto::HELLO_ACK, sizeof(proto::Header))) {
    if (!peerFound) {
      memcpy(peerMac, info->src_addr, 6);
      peerFound = true;
    }
  }
}

static bool addPeer(const uint8_t *mac) {
  esp_now_peer_info_t p = {};
  memcpy(p.peer_addr, mac, 6);
  p.channel = 0;  // 今のチャンネル
  p.ifidx = WIFI_IF_STA;
  p.encrypt = false;
  return esp_now_add_peer(&p) == ESP_OK;
}

static void printStats(const char *tag, const Stats &s) {
  Serial.printf("[ground] %s recv=%lu lost=%lu dup=%lu gap_max=%lu gap>5ms=%lu gap>10ms=%lu gap>20ms=%lu "
                "gap>50ms=%lu lat_n=%lu lat_avg=%ld lat_min=%ld lat_max=%ld",
                tag, (unsigned long)s.recv, (unsigned long)s.lost, (unsigned long)s.dup,
                (unsigned long)s.gapMax, (unsigned long)s.gap5, (unsigned long)s.gap10,
                (unsigned long)s.gap20, (unsigned long)s.gap50, (unsigned long)s.latN,
                (long)(s.latN ? s.latSum / s.latN : 0), (long)(s.latN ? s.latMin : 0),
                (long)(s.latN ? s.latMax : 0));
}

static uint32_t percentile(const uint32_t *h, uint32_t n, double q) {  // その割合が収まる上限 [µs]
  uint32_t want = (uint32_t)ceil(n * q), c = 0;
  for (int i = 0; i <= HIST_N; i++) {
    c += h[i];
    if (c >= want) return (i + 1) * HIST_US;
  }
  return 0;
}

static bool onLine(const char *line) {
  if (strcmp(line, "reset") == 0) {
    portENTER_CRITICAL(&mux);
    win = total = ZERO;
    memset(hist, 0, sizeof(hist));
    haveLast = false;
    portEXIT_CRITICAL(&mux);
    Serial.println("[ground] stats reset");
    return true;
  }
  if (strcmp(line, "stats") == 0) {
    static uint32_t h[HIST_N + 1];
    portENTER_CRITICAL(&mux);
    Stats s = total;
    memcpy(h, hist, sizeof(h));
    portEXIT_CRITICAL(&mux);
    printStats("total", s);
    Serial.printf(" lat_p50=%lu lat_p99=%lu lat_p999=%lu\n", (unsigned long)percentile(h, s.latN, 0.5),
                  (unsigned long)percentile(h, s.latN, 0.99), (unsigned long)percentile(h, s.latN, 0.999));
    return true;
  }
  return inv::handleLine(line) || handleCommonCommand(line);
}

static void setupRadio() {
  WiFi.mode(WIFI_STA);
  esp_wifi_set_ps(WIFI_PS_NONE);  // 省電力を切る（受信の遅れを減らす）
  if (esp_now_init() != ESP_OK) {
    Serial.println("[ground] esp_now_init failed");
    return;
  }
  esp_now_register_recv_cb(onRecv);
  addPeer(BCAST);
  Serial.printf("[ground] ESP-NOW ready, channel=%d. searching cart...\n", (int)WiFi.channel());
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
  setupRadio();

  // loop() が 500 ms 止まったら再起動する（PWM はその前に、100 ms で割り込みが止める）
  esp_task_wdt_config_t w = {500, 0, true};
  esp_task_wdt_reconfigure(&w);
  enableLoopWDT();
}

void loop() {
  static uint32_t lastHello = 0, lastReport = 0, lastPing = 0, seq = 0;
  uint32_t nowMs = millis();
  serviceSerial(onLine);
  inv::poll();

  if (!peerAdded && peerFound) {
    peerAdded = addPeer(peerMac);
    if (peerAdded) proto::setPeerRate(peerMac);
    Serial.printf("[ground] cart found: %02X:%02X:%02X:%02X:%02X:%02X\n", peerMac[0], peerMac[1],
                  peerMac[2], peerMac[3], peerMac[4], peerMac[5]);
  }
  // 台車を探している間と、返事が 2 秒ないとき（台車の再起動など）は HELLO で呼びかける
  if ((!peerAdded || nowMs - lastPongMs > 2000) && nowMs - lastHello >= 500) {
    lastHello = nowMs;
    proto::Header h{proto::VERSION, proto::HELLO};
    esp_now_send(BCAST, (const uint8_t *)&h, sizeof(h));
  }
  if (peerAdded && nowMs - lastPing >= PING_PERIOD_MS) {
    lastPing = nowMs;
    proto::Ping p{{proto::VERSION, proto::PING}, seq++, micros(), 0};
    esp_now_send(peerMac, (const uint8_t *)&p, sizeof(p));
  }

  if (nowMs - lastReport >= 1000) {
    lastReport = nowMs;
    printHeartbeat();
    if (peerAdded) {
      portENTER_CRITICAL(&mux);
      Stats s = win;
      win = ZERO;
      portEXIT_CRITICAL(&mux);
      printStats("1s", s);
      Serial.printf(" sync_rtt=%lu\n", (unsigned long)bestRtt);
    }
  }
  delay(1);
}
