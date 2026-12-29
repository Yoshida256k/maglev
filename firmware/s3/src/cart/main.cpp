// 台車（ESP32-S3 Super Mini）
//   1 kHz で TELEMETRY（位置・速度・時刻）を地上へ送る。位置はホールセンサー（hall.cpp）で測る。使っていなければ「決まっていない」とする
//   センサーの今の値（SENSORS）を 100 ms ごとに送る。画面に出すだけで、制御には使わない
//   SIM 1 で走行を模擬し、その位置と速度を送る（sim.cpp）
//   PING には台車の時刻を足して PONG を返す（地上が 2 台の時計を合わせるため）
//   USB シリアル：1 秒ごとの表示・エコー・"ch <n>"・"reboot"・"SIM ..."・"HALL ..."・"IMU ..."・"PLACE <mm>"（この 4 つは、地上から無線でも受け付ける）
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <protocol.h>
#include <sender.h>
#include <text.h>
#include <atomic>
#include "../common/board_info.h"
#include "../common/status_led.h"
#include "adc.h"
#include "hall.h"
#include "imu.h"
#include "reply.h"
#include "sim.h"

static uint8_t groundMac[6];
static volatile bool helloSeen = false;  // 受信コールバックで立てる
static volatile bool peerAdded = false;

static proto::Sender tx;
static std::atomic<uint32_t> teleSent{0}, teleSkip{0}, restarts{0};
static TaskHandle_t teleTask = nullptr;

// PONG・HELLO_ACK の送信待ち。telemetryTask が、TELEMETRY より先に 1 つずつ送る
struct Out {
  uint32_t rxUs;  // PONG：PING を受けた時刻
  uint8_t len;
  uint8_t data[sizeof(proto::Ping)];
};
static QueueHandle_t outbox = nullptr;

static void post(const void *data, size_t len, uint32_t rxUs = 0) {
  Out o;
  o.rxUs = rxUs;
  o.len = len;
  memcpy(o.data, data, len);
  if (outbox) xQueueSend(outbox, &o, 0);
}

static void onSent(const esp_now_send_info_t *, esp_now_send_status_t status) { tx.onSent(status); }

static void IRAM_ATTR onFree() {  // 次を送れるようになった
  if (teleTask) xTaskNotifyGive(teleTask);
}

static void rememberGround(const uint8_t *mac) {
  if (helloSeen) return;
  memcpy(groundMac, mac, 6);
  helloSeen = true;
}

static proto::TextReceiver commands;  // 地上から無線で届いたコマンド。loop() が実行する
static proto::TextSender replies;     // その返事
static volatile uint32_t lastHeardMs = 0;  // 地上から最後に受けた時刻

// 地上がチャンネルを選んでいる間（TUNE）は、何も送らない。決まったら、loop() が移る
static volatile uint32_t quietAt = 0, quietMs = 0;
static volatile uint8_t moveTo = 0;
static bool IRAM_ATTR quiet() {
  uint32_t at = quietAt;  // 先に読む（受信は別のコアで進む）
  return quietMs && millis() - at < quietMs;
}

// 地上の声が 2 秒聞こえない（地上の再起動など）。チャンネルを替えて探す間は、何も送らずに聞く。
// 相手がいないのに送り続けると、送り直しで手一杯になり、地上の呼びかけを聞き逃す（2026-12-28 に実測：40 秒以上つながらなかった）
static bool IRAM_ATTR lost() {
  uint32_t heard = lastHeardMs;  // 先に読む（受信は別のコアで進むので、後から読むと millis() を追い越すことがある）
  return millis() - heard > 2000;
}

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
    if (p.look) hall::look();
    post(&p, sizeof(p), now);
  } else if (proto::valid(data, len, proto::TUNE, sizeof(proto::Tune))) {
    if (peerAdded && memcmp(info->src_addr, groundMac, 6)) return;  // ほかの地上のもの
    proto::Tune t;
    memcpy(&t, data, sizeof(t));
    quietAt = millis();
    quietMs = t.quiet_ms;
    if (t.ch >= 1 && t.ch <= 13) moveTo = t.ch;
  } else if (commands.onRecv(data, len)) {
  } else if (proto::valid(data, len, proto::SIM_DRIVE, sizeof(proto::SimDrive))) {
    proto::SimDrive d;
    memcpy(&d, data, sizeof(d));
    sim::onDrive(d);
  }
}

static bool fromRadio = false;    // 今のコマンドが無線で届いたもの

void say(const char *fmt, ...) {
  static char s[sizeof(proto::Text::s)];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(s, sizeof(s), fmt, ap);
  va_end(ap);
  Serial.println(s);
  if (fromRadio && peerAdded) replies.push(s);
}

static bool command(const char *line) {
  double mm;
  if (sscanf(line, "PLACE %lf", &mm) == 1) {  // 台車を置いた位置を教える（模擬では、その位置に置く）
    if (sim::on()) sim::place(mm);
    bool used = hall::on() && (!sim::on() || sim::hallOn());
    say("OK PLACE x=%.1f hall=%d ok=%d", mm, used, used ? hall::place(mm) : sim::on());
    return true;
  }
  return sim::handleLine(line) || hall::handleLine(line) || imu::handleLine(line);
}

// 前の送信が終わるのを、次の 1 ms まで待つ
static bool IRAM_ATTR waitFree() {
  while (!tx.free())
    if (!ulTaskNotifyTake(pdTRUE, 1)) return tx.free();
  return true;
}

static const uint32_t SENSORS_US = 100000;
static std::atomic<int16_t> chip10{0};  // チップの温度 [0.1 ℃]。画面に出すだけ

static void IRAM_ATTR telemetryTask(void *) {
  uint32_t seq = 0, sensorsAt = 0;
  TickType_t wake = xTaskGetTickCount();
  static Out o;
  for (;;) {
    vTaskDelayUntil(&wake, pdMS_TO_TICKS(1));  // FreeRTOS の 1 tick = 1 ms
    if (xTaskGetTickCount() - wake > 1) wake = xTaskGetTickCount();  // 遅れた分を、後から取り返そうとしない
    sim::step();
    hall::step();
    sim::checkHall();
    uint32_t now = micros();
    if (!peerAdded || quiet() || lost()) continue;
    if (xQueuePeek(outbox, &o, 0)) {
      if (!waitFree()) continue;
      if (o.data[1] == proto::PONG) {  // 送るまで待った分は、受けた時刻と送る時刻の真ん中にすれば、時計合わせがずれない
        uint32_t mid = o.rxUs + (micros() - o.rxUs) / 2;
        memcpy(o.data + offsetof(proto::Ping, t_cart_us), &mid, 4);
      }
      if (tx.send(groundMac, o.data, o.len)) xQueueReceive(outbox, &o, 0);
      continue;
    }
    if (replies.busy()) {
      if (!waitFree()) continue;  // 空いたときには、前の結果も分かっている
      if (replies.poll(tx, groundMac, [](const char *) {}) == replies.SENT) continue;
    }
    if (sim::muted()) continue;
    if (now - sensorsAt >= SENSORS_US) {  // この 1 回だけ、TELEMETRY の代わりに送る
      proto::Sensors s = {};
      s.h = {proto::VERSION, proto::SENSORS};
      hall::fill(s);
      imu::fill(s);
      s.chip_10 = chip10;
      if (waitFree() && tx.send(groundMac, &s, sizeof(s))) sensorsAt = now;
      continue;
    }
    proto::Telemetry t{{proto::VERSION, proto::TELEMETRY}, seq, now, 0, 0, 0, 0};
    if (sim::on() && !sim::hallOn()) {
      sim::fill(t);
      t.t_us = sim::at();  // 計算にかかった時間（約 0.25 ms。30 km/h では電気角 10°）の分、位置が遅れて伝わらないように
    } else if (hall::on()) {
      hall::fill(t);
      t.t_us = hall::at();
      if (sim::on()) t.flags |= proto::SIMULATED;
    }
    if (waitFree() && tx.send(groundMac, &t, sizeof(t))) {
      seq++;
      teleSent++;
    } else {
      teleSkip++;  // 古い値はためない。次の 1 ms で新しい値を送る
    }
  }
}

static bool startEspNow() {
  if (esp_now_init() != ESP_OK) return false;
  esp_now_register_recv_cb(onRecv);
  esp_now_register_send_cb(onSent);
  return true;
}

static bool radioOk = false;

static void showLed() {
  uint32_t heard = lastHeardMs;  // 先に読む（受信は別のコアで進む）
  if (!radioOk) return led::show(led::RED);
  if (!peerAdded || millis() - heard > 1500) return led::show(led::BLUE, led::SLOW);
  if (sim::on()) return led::show(led::PURPLE);
  if (imu::missing()) return led::show(led::YELLOW, led::SLOW);
  led::show(hall::ready() ? led::CYAN : led::GREEN);
}

void setup() {
  led::begin();
  beginUsb();
  delay(1500);
  printBoardInfo();
  hall::begin();
  imu::begin();
  outbox = xQueueCreate(6, sizeof(Out));

  WiFi.mode(WIFI_STA);
  esp_wifi_set_ps(WIFI_PS_NONE);
  if (!commands.begin() || !replies.begin() || !tx.begin(onFree) || !startEspNow()) {
    Serial.println("[cart] esp_now_init failed");
    return;
  }
  radioOk = true;
  // 無線の処理はコア 0。送信タスクはコア 1 で、loop()（表示）より優先する
  xTaskCreatePinnedToCore(telemetryTask, "telemetry", 4096, nullptr, 5, &teleTask, 1);
  Serial.printf("[cart] ESP-NOW ready, channel=%d. waiting for ground...\n", (int)WiFi.channel());
}

void loop() {
  static uint32_t lastReport = 0, lastAck = 0;
  serviceSerial([](const char *line) { return command(line) || handleCommonCommand(line); });
  static proto::Text t;
  while (commands.pop(t)) {
    fromRadio = true;
    if (!command(t.s)) say("ERR unknown command %.40s", t.s);
    fromRadio = false;
  }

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
  if (uint8_t ch = moveTo) {
    moveTo = 0;
    if (ch != WiFi.channel()) {
      esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
      Serial.printf("[cart] moved to channel=%d\n", ch);
    }
  }
  // 地上の声が 2 秒聞こえなければ、チャンネルを替えて探す（台車は再起動すると 1 に戻るため）。HELLO は 0.5 秒ごと
  static uint32_t lastHop = 0;
  if (lost() && millis() - lastHop > 700) {
    static int k = 0;
    lastHop = millis();
    k = (k + 1) % proto::CHANNEL_N;
    esp_wifi_set_channel(proto::CHANNELS[k], WIFI_SECOND_CHAN_NONE);
    Serial.printf("[cart] searching ground, channel=%d\n", proto::CHANNELS[k]);
  }
  // 地上が再起動したときに備え、HELLO を受けている間は ACK を返す（0.5 秒に 1 回まで）
  if (peerAdded && helloSeen && millis() - lastAck >= 500) {
    lastAck = millis();
    helloSeen = false;
    proto::Header h{proto::VERSION, proto::HELLO_ACK};
    post(&h, sizeof(h));
  }
  if (tx.broken()) {  // 送信だけが止まった。無線を入れ直し、上の処理で地上をもう一度登録する
    peerAdded = false;
    adc::hold(true);  // 無線の準備の間は、ADC を止めておく（adc.h）
    delay(3);
    tx.restart();
    adc::hold(false);
    if (startEspNow()) helloSeen = true;
    restarts++;
    Serial.println("[cart] radio restarted");
  }

  if (millis() - lastReport >= 1000) {
    lastReport = millis();
    float t = temperatureRead();
    if (!isnan(t)) chip10 = (int16_t)lroundf(t * 10);
    printHeartbeat();
    Serial.printf("[cart] tele sent=%lu skip=%lu send_err=%lu tx_fail=%lu stuck=%lu restart=%lu text_retry=%lu text_lost=%lu text_dup=%lu\n",
                  (unsigned long)teleSent.exchange(0), (unsigned long)teleSkip.exchange(0),
                  (unsigned long)tx.errors.exchange(0), (unsigned long)tx.failed.exchange(0),
                  (unsigned long)tx.stuck.exchange(0), (unsigned long)restarts.load(), (unsigned long)replies.retries,
                  (unsigned long)replies.lost, (unsigned long)commands.dup);
  }
  showLed();
  delay(1);
}
