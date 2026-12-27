// 台車との無線（ESP-NOW）：台車を探す、時計を合わせる、位置を受けて今の位置を予測する、片道テストの集計
//   片道の遅れは、10 回/秒の PING で 2 台の時計の差を求めて計算する（行きと帰りの遅れが同じという仮定つき）
#include "radio.h"
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include <sender.h>
#include "params.h"
#include "console.h"

namespace radio {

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

// ---- 台車の最新の値（mux で守る） ----
static proto::Telemetry lastTele;
static uint32_t teleGroundUs = 0;  // 測った時刻を、地上の micros() に直したもの
static bool haveTele = false;
static uint32_t jumps = 0;         // 位置が、速度から考えられないほど飛んだ回数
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

// 1 周でひとつながりの長さ [mm]（周回数も入れた位置）
static double IRAM_ATTR totalMm(const proto::Telemetry &t) { return t.lap * prm::L_TRACK_MM + t.pos_um * 1e-3; }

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
  if (haveLat) {
    uint32_t tg = t.t_us + (uint32_t)clockOfs;
    if (haveTele && (lastTele.flags & proto::POS_VALID) && (t.flags & proto::POS_VALID)) {
      double pred = totalMm(lastTele) + lastTele.vel_mm_s * ((int32_t)(t.t_us - lastTele.t_us) * 1e-6);
      if (fabs(totalMm(t) - pred) > prm::POS_JUMP_MAX) jumps++;
    }
    lastTele = t;
    teleGroundUs = tg;
    haveTele = true;
  } else {
    haveTele = false;  // 時計が合うまで使わない
  }
  lastSeq = t.seq;
  lastRxUs = now;
  haveLast = true;
  portEXIT_CRITICAL(&mux);
}

static QueueHandle_t texts;  // 台車からの返事。loop() が表示する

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
  } else if (proto::valid(data, len, proto::TEXT, sizeof(proto::Text))) {
    xQueueSend(texts, data, 0);
  } else if (proto::valid(data, len, proto::HELLO_ACK, sizeof(proto::Header))) {
    if (!peerFound) {
      memcpy(peerMac, info->src_addr, 6);
      peerFound = true;
    }
    if (!memcmp(peerMac, info->src_addr, 6)) lastPongMs = millis();  // 戻ってきた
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

// 相手がいないのに送り続けると、再送で送信待ちが詰まる。返事のある間だけ送る
static proto::Sender tx;
static bool waiting = false;            // PING・コマンドが、送信の空きを待っている。その間、模擬の出力（1 ms ごと）は譲る
static QueueHandle_t outTexts;          // 台車へのコマンドの送信待ち
static bool IRAM_ATTR cartAlive() { return peerAdded && millis() - lastPongMs < 1000; }
static void onSent(const esp_now_send_info_t *, esp_now_send_status_t status) { tx.onSent(status); }

static bool startEspNow() {
  if (esp_now_init() != ESP_OK) return false;
  esp_now_register_recv_cb(onRecv);
  esp_now_register_send_cb(onSent);
  return addPeer(BCAST);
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

bool handleLine(const char *line) {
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
  return false;
}

void begin() {
  texts = xQueueCreate(4, sizeof(proto::Text));
  outTexts = xQueueCreate(4, sizeof(proto::Text));
  WiFi.mode(WIFI_STA);
  esp_wifi_set_ps(WIFI_PS_NONE);  // 省電力を切る（受信の遅れを減らす）
  if (!tx.begin() || !startEspNow()) {
    Serial.println("[ground] esp_now_init failed");
    return;
  }
  Serial.printf("[ground] ESP-NOW ready, channel=%d. searching cart...\n", (int)WiFi.channel());
}

void poll() {
  static uint32_t lastHello = 0, lastPing = 0, seq = 0;
  uint32_t nowMs = millis();
  static proto::Text t;
  while (xQueueReceive(texts, &t, 0)) {
    t.s[sizeof(t.s) - 1] = 0;
    out.printf("CART %s\n", t.s);
  }
  if (!peerAdded && peerFound) {
    peerAdded = addPeer(peerMac);
    if (peerAdded) proto::setPeerRate(peerMac);
    Serial.printf("[ground] cart found: %02X:%02X:%02X:%02X:%02X:%02X\n", peerMac[0], peerMac[1],
                  peerMac[2], peerMac[3], peerMac[4], peerMac[5]);
  }
  // 台車を探している間と、返事が 1 秒ないとき（台車の再起動など）は HELLO で呼びかける
  waiting = false;
  if (!cartAlive() && nowMs - lastHello >= 500) {
    proto::Header h{proto::VERSION, proto::HELLO};
    if (tx.send(BCAST, &h, sizeof(h))) lastHello = nowMs;
    else waiting = true;
  }
  if (cartAlive() && nowMs - lastPing >= PING_PERIOD_MS) {
    proto::Ping p{{proto::VERSION, proto::PING}, seq, micros(), 0};
    if (tx.send(peerMac, &p, sizeof(p))) seq++, lastPing = nowMs;
    else waiting = true;
  }
  if (xQueuePeek(outTexts, &t, 0)) {
    if (!cartAlive() || tx.send(peerMac, &t, sizeof(t))) xQueueReceive(outTexts, &t, 0);
    else waiting = true;
  }
  if (tx.broken()) {  // 送信だけが止まった。無線を入れ直す（途切れが長ければ、運転は FAULT RADIO で止まる）
    peerAdded = false;
    tx.restart();
    startEspNow();
    Serial.println("[ground] radio restarted");
  }
}

void printSecond() {
  if (!peerAdded) return;
  portENTER_CRITICAL(&mux);
  Stats s = win;
  win = ZERO;
  portEXIT_CRITICAL(&mux);
  printStats("1s", s);
  Serial.printf(" sync_rtt=%lu tx_err=%lu\n", (unsigned long)bestRtt, (unsigned long)tx.errors);
}

Cart IRAM_ATTR cart() {
  portENTER_CRITICAL(&mux);
  proto::Telemetry t = lastTele;
  uint32_t tg = teleGroundUs, rx = lastRxUs, j = jumps, now = micros();
  bool have = haveTele;
  portEXIT_CRITICAL(&mux);
  Cart c = {};
  c.jumps = j;
  if (!have) {
    c.ageUs = UINT32_MAX;
    return c;
  }
  int32_t dt = (int32_t)(now - tg);  // 測ってからの時間
  uint32_t quiet = now - rx;         // 受けてからの時間
  c.ageUs = dt > 0 && (uint32_t)dt > quiet ? (uint32_t)dt : quiet;
  c.valid = t.flags & proto::POS_VALID;
  c.sim = t.flags & proto::SIMULATED;
  c.v = t.vel_mm_s * 1e-3f;
  c.x = totalMm(t) + t.vel_mm_s * (dt * 1e-6f);
  return c;
}

bool sendText(const char *s) {
  if (!cartAlive()) return false;
  proto::Text t{{proto::VERSION, proto::TEXT}, {}};
  strlcpy(t.s, s, sizeof(t.s));
  return xQueueSend(outTexts, &t, 0);
}

bool IRAM_ATTR sendSim(uint32_t theta, float fHz, float m, bool on, uint16_t sections, float vdc) {
  if (!cartAlive() || !synced || waiting) return false;
  proto::SimDrive d{{proto::VERSION, proto::SIM_DRIVE}, micros() - (uint32_t)clockOfs, theta, (int32_t)lroundf(fHz * 1000),
                    (int16_t)lroundf(m * 32767), on, sections, (uint16_t)lroundf(vdc * 100)};
  return tx.send(peerMac, &d, sizeof(d));  // 前の送信が終わっていなければ false
}

}  // namespace radio
