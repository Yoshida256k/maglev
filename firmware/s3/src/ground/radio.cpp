// 台車との無線（ESP-NOW）：台車を探す、時計を合わせる、位置を受けて今の位置を予測する、片道テストの集計
//   片道の遅れは、10 回/秒の PING で 2 台の時計の差を求めて計算する（行きと帰りの遅れが同じという仮定つき）
#include "radio.h"
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include <sender.h>
#include <text.h>
#include "params.h"
#include "console.h"

namespace radio {

static const uint8_t BCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
static const uint32_t PING_PERIOD_MS = 100;

static uint8_t peerMac[6];
static volatile bool peerFound = false;  // 受信コールバックで立てる
static bool peerAdded = false;
static volatile uint32_t lastPongMs = 0;
static volatile bool tuning = false;  // チャンネルを選んでいる。その間は、ほかのものを送らない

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

// ---- 画面に出す、電波の強さと受信の間隔（INV STATUS のたびに 0 に戻す。mux で守る） ----
static int32_t rssiSum = 0;
static uint32_t rssiN = 0, linkGap = 0;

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
  if (tuning) haveLast = false;  // チャンネルを選んでいる間は、途切れて当たり前なので数えない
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
  if (haveGap && gap > linkGap) linkGap = gap;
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

static proto::TextReceiver replies;  // 台車からの返事。loop() が表示する

// ---- 台車のセンサーの値（画面に出すだけ） ----
static proto::Sensors lastSensors;
static volatile bool haveSensors = false;
static volatile uint32_t sensorsN = 0;
static volatile uint32_t sensorsMs = 0;  // 受けた時刻
static bool looking = false;             // INV SENS を受けてからしばらくの間、台車に「見ている」と伝える
static uint32_t lookMs = 0;
static const uint32_t LOOK_MS = 2000;

uint32_t IRAM_ATTR sensorsCount() { return sensorsN; }

void IRAM_ATTR sensors(proto::Sensors &s) {
  portENTER_CRITICAL(&mux);
  s = lastSensors;
  portEXIT_CRITICAL(&mux);
}

float sensorsAgeMs() {
  if (!haveSensors) return 99999;
  uint32_t at = sensorsMs;  // 先に読む（受信は別のコアで進むので、後から読むと millis() を追い越すことがある）
  return fminf(millis() - at, 99999);
}

void printSensors() {
  lookMs = millis();
  looking = true;
  float age = sensorsAgeMs();
  portENTER_CRITICAL(&mux);
  proto::Sensors s = lastSensors;
  portEXIT_CRITICAL(&mux);
  auto on = [&](uint16_t f) { return (s.flags & f) != 0; };
  out.printf("OK INV SENS age_ms=%.0f hall=%d hcal=%d hbusy=%d hread=%d hsim=%d v=%u,%u,%u,%u,%u,%u amp=%.2f "
             "imu=%d ion=%d ical=%d clip=%d rate=%.2f yaw=%.1f acc=%.3f,%.3f,%.3f temp=%.1f err=%u chip=%.1f\n",
             age, on(proto::HALL_ON), on(proto::HALL_CAL), on(proto::HALL_BUSY), on(proto::HALL_READ), on(proto::HALL_SIM),
             s.hall_mv[0], s.hall_mv[1], s.hall_mv[2], s.hall_mv[3], s.hall_mv[4], s.hall_mv[5], s.hall_amp / 1000.0,
             on(proto::IMU_FOUND), on(proto::IMU_ON), on(proto::IMU_CAL), on(proto::IMU_CLIP), s.rate, s.yaw,
             s.acc_mg[0] / 1000.0, s.acc_mg[1] / 1000.0, s.acc_mg[2] / 1000.0, s.temp_10 / 10.0, s.imu_errors, s.chip_10 / 10.0);
}

static void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  uint32_t now = micros();
  if (proto::valid(data, len, proto::TELEMETRY, sizeof(proto::Telemetry))) {
    proto::Telemetry t;
    memcpy(&t, data, sizeof(t));
    onTelemetry(t, now);
    if (info->rx_ctrl) {
      portENTER_CRITICAL(&mux);
      rssiSum += info->rx_ctrl->rssi;
      rssiN++;
      portEXIT_CRITICAL(&mux);
    }
  } else if (proto::valid(data, len, proto::PONG, sizeof(proto::Ping))) {
    proto::Ping p;
    memcpy(&p, data, sizeof(p));
    onPong(p, now);
  } else if (proto::valid(data, len, proto::SENSORS, sizeof(proto::Sensors))) {
    portENTER_CRITICAL(&mux);
    memcpy(&lastSensors, data, sizeof(lastSensors));
    portEXIT_CRITICAL(&mux);
    sensorsMs = millis();
    sensorsN = sensorsN + 1;
    haveSensors = true;
  } else if (replies.onRecv(data, len)) {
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
static proto::TextSender commands;      // 台車へのコマンド
static bool placeLost = false;          // 最後に教えた「置いた位置」が、台車に届かなかった
static bool IRAM_ATTR cartAlive() { return peerAdded && !tuning && millis() - lastPongMs < 1000; }
static volatile uint32_t sentUs = 0;    // 最後の送信が終わった時刻
static void onSent(const esp_now_send_info_t *, esp_now_send_status_t status) {
  sentUs = micros();
  tx.onSent(status);
}

static bool startEspNow() {
  if (esp_now_init() != ESP_OK) return false;
  esp_now_register_recv_cb(onRecv);
  esp_now_register_send_cb(onSent);
  return addPeer(BCAST);
}

// ---- チャンネルを選ぶ ----
// 1・6・11 で短い合図（TUNE）を送り続け、送り終わるまでの時間の平均が最も短いものにする。混んでいると、空くまで待たされて
// 長くなる。合図は、台車への「静かに」も兼ねる（台車の 1 kHz の送信で、今のチャンネルだけが混んで見えるのを防ぐ）。
// 妨害は出たり消えたりするので、1 つをまとめて測らず、短く区切って 3 周する
static const int TUNE_ROUNDS = 3, TUNE_MS = 80, TUNE_TELL = 6;
static const uint16_t QUIET_MS = 1000;       // 地上が途中で止まっても、台車はこの時間で元に戻る
static int tuneStep = 0, tuneBest = 0, told = 0;
static bool probing = false;
static proto::Sender::Result heard{0};       // 行き先の知らせが、台車に届いたか
static uint32_t tuneAt = 0, probeUs = 0, tuneSum[proto::CHANNEL_N], tuneCnt[proto::CHANNEL_N];

static uint8_t channel() {
  uint8_t ch = 0;
  wifi_second_chan_t second;
  esp_wifi_get_channel(&ch, &second);
  return ch;
}

static uint32_t tuneAvg(int k) { return tuneCnt[k] ? tuneSum[k] / tuneCnt[k] : 0; }

static const int MEASURE = TUNE_ROUNDS * proto::CHANNEL_N;  // ここまでは測る。その後の CHANNEL_N 回は、行き先を知らせる

static void tuneEnter(int step) {
  tuneStep = step;
  told = 0;
  heard = 0;
  tuneAt = millis();
  // 知らせるときは、選んだチャンネルが最後になる順に回る
  int k = step < MEASURE ? step % proto::CHANNEL_N : (tuneBest + 1 + step - MEASURE) % proto::CHANNEL_N;
  esp_wifi_set_channel(proto::CHANNELS[k], WIFI_SECOND_CHAN_NONE);
}

static void tunePoll() {  // 1 回に 1 つだけ進める（loop() を止めない）
  if (!tx.free()) return;
  proto::Tune t{{proto::VERSION, proto::TUNE}, 0, QUIET_MS};
  if (tuneStep < MEASURE) {
    int k = tuneStep % proto::CHANNEL_N;
    if (probing) tuneSum[k] += sentUs - probeUs, tuneCnt[k]++;
    probing = false;
    if (millis() - tuneAt < TUNE_MS) {
      probeUs = micros();
      probing = tx.send(BCAST, &t, sizeof(t));
      return;
    }
    if (tuneStep == MEASURE - 1)
      for (int i = tuneBest = 0; i < proto::CHANNEL_N; i++)
        if (tuneCnt[i] && (!tuneCnt[tuneBest] || tuneAvg(i) < tuneAvg(tuneBest))) tuneBest = i;
    return tuneEnter(tuneStep + 1);
  }
  t.ch = proto::CHANNELS[tuneBest];
  t.quiet_ms = 50;  // 地上がそのチャンネルへ行くまで
  if (told < TUNE_TELL && heard != 1) {  // 全員あては、混んでいると大半が消える。つながっていた台車には、届くまで送り直す形でも交互に知らせる
    bool direct = peerAdded && told % 2 == 0;
    if (tx.send(direct ? peerMac : BCAST, &t, sizeof(t), direct ? &heard : nullptr) || millis() - tuneAt > 50) told++;
    return;
  }
  if (tuneStep < MEASURE + proto::CHANNEL_N - 1) return tuneEnter(tuneStep + 1);
  portENTER_CRITICAL(&mux);
  haveLast = false;  // 選んでいた間を、途切れとして数えない
  portEXIT_CRITICAL(&mux);
  tuning = false;
  out.print("EVT INV CHANNEL ");
  printChannel();
}

bool usable(double ch) {
  for (uint8_t c : proto::CHANNELS)
    if (ch == c) return true;
  return ch == 0;
}

bool tune(int ch) {
  if (tuning || commands.busy()) return false;
  int first = 0;
  if (ch) {
    for (tuneBest = 0; tuneBest < proto::CHANNEL_N - 1 && proto::CHANNELS[tuneBest] != ch;) tuneBest++;
    first = MEASURE;
  }
  memset(tuneSum, 0, sizeof(tuneSum));
  memset(tuneCnt, 0, sizeof(tuneCnt));
  probing = false;
  tuning = true;
  tuneEnter(first);
  return true;
}

void printChannel() {
  out.printf("ch=%d busy=%d", channel(), (int)tuning);
  for (int k = 0; k < proto::CHANNEL_N; k++) out.printf(" t%d=%lu", proto::CHANNELS[k], (unsigned long)(tuning ? 0 : tuneAvg(k)));
  out.println();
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
  if (!strncmp(line, "ch ", 3)) {  // 手で決めた。変えるのは handleCommonCommand()
    tuning = false;
    memset(tuneCnt, 0, sizeof(tuneCnt));
  }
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
  WiFi.mode(WIFI_STA);
  esp_wifi_set_ps(WIFI_PS_NONE);  // 省電力を切る（受信の遅れを減らす）
  if (!replies.begin() || !commands.begin() || !tx.begin() || !startEspNow()) {
    Serial.println("[ground] esp_now_init failed");
    return;
  }
  Serial.printf("[ground] ESP-NOW ready, channel=%d. searching cart...\n", (int)WiFi.channel());
  tune((int)prm::CHANNEL);
}

static bool isPlace(const char *s) { return !strncmp(s, "PLACE", 5); }

static void onLost(const char *s) {
  if (isPlace(s)) placeLost = true;
  out.printf("CART ERR not delivered (%s)\n", s);
}

static const uint32_t HELLO_MS = 50;

void poll() {
  static uint32_t lastHello = 0, lastPing = 0, seq = 0;
  uint32_t nowMs = millis();
  static proto::Text t;
  while (replies.pop(t)) out.printf("CART %s\n", t.s);
  if (!peerAdded && peerFound) {
    peerAdded = addPeer(peerMac);
    if (peerAdded) proto::setPeerRate(peerMac);
    Serial.printf("[ground] cart found: %02X:%02X:%02X:%02X:%02X:%02X\n", peerMac[0], peerMac[1],
                  peerMac[2], peerMac[3], peerMac[4], peerMac[5]);
  }
  if (tuning && !tx.broken()) return tunePoll();
  // 台車を探している間と、返事が 1 秒ないとき（台車の再起動など）は HELLO で呼びかける。
  // 全員あて（BCAST）は送り直しがなく、電波が混んでいると 8〜9 割が消える（2026-12-28 に実測）。台車が同じチャンネルにいる 0.7 秒の間に
  // 届くよう、短い間隔で送る。前につながっていた台車には、届くまで送り直す形（あて先つき）でも交互に送る
  waiting = false;
  if (!cartAlive() && nowMs - lastHello >= HELLO_MS) {
    static bool direct = false;
    proto::Header h{proto::VERSION, proto::HELLO};
    if (tx.send(peerAdded && direct ? peerMac : BCAST, &h, sizeof(h))) lastHello = nowMs, direct = !direct;
    else waiting = true;
  }
  if (looking && nowMs - lookMs >= LOOK_MS) looking = false;
  if (cartAlive() && nowMs - lastPing >= PING_PERIOD_MS) {
    proto::Ping p{{proto::VERSION, proto::PING}, seq, micros(), 0, looking};
    if (tx.send(peerMac, &p, sizeof(p))) seq++, lastPing = nowMs;
    else waiting = true;
  }
  if (peerAdded && commands.poll(tx, peerMac, onLost) == commands.WAIT) waiting = true;
  if (tx.broken()) {  // 送信だけが止まった。無線を入れ直す（途切れが長ければ、運転は FAULT RADIO で止まる）
    tuning = false;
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
  Serial.printf(" sync_rtt=%lu tx_err=%lu tx_fail=%lu text_retry=%lu text_lost=%lu text_dup=%lu\n", (unsigned long)bestRtt,
                (unsigned long)tx.errors, (unsigned long)tx.failed, (unsigned long)commands.retries, (unsigned long)commands.lost,
                (unsigned long)replies.dup);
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

Link takeLink() {
  portENTER_CRITICAL(&mux);
  uint32_t n = rssiN, gap = linkGap, rx = lastRxUs, now = micros();
  int32_t sum = rssiSum;
  bool have = haveLast;
  rssiSum = 0;
  rssiN = linkGap = 0;
  portEXIT_CRITICAL(&mux);
  if (have && now - rx > gap) gap = now - rx;  // 途切れている最中なら、今までの長さ
  return {n ? (float)sum / n : 0, have ? fminf(gap / 1000.0f, 99999) : 99999};
}

bool sendText(const char *s) {
  bool ok = cartAlive() && commands.push(s);
  if (isPlace(s)) placeLost = !ok;
  return ok;
}

const char *textProblem() { return commands.busy() ? "BUSY" : placeLost ? "PLACE" : nullptr; }

bool IRAM_ATTR sendSim(uint32_t theta, float fHz, float m, bool on, uint16_t sections, float vdc) {
  if (!cartAlive() || !synced || waiting) return false;
  proto::SimDrive d{{proto::VERSION, proto::SIM_DRIVE}, micros() - (uint32_t)clockOfs, theta, (int32_t)lroundf(fHz * 1000),
                    (int16_t)lroundf(m * 32767), on, sections, (uint16_t)lroundf(vdc * 100)};
  return tx.send(peerMac, &d, sizeof(d));  // 前の送信が終わっていなければ false
}

}  // namespace radio
