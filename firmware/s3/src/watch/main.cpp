// 見張り役（台車の Super Mini を一時的に使う）：地上の SD の線を見張り、一瞬でも High になったら記録する
//
// 地上の SD（GPIO8、基板の D5）→ この基板の GPIO4、GND どうし、の 2 本だけつなぐ。
// 地上のボードがリセット中・書き込み中・電源オフでも、こちらは別のマイコンなので見張り続けられる。
//
// 数え方は 3 通り。どれか 1 つでも反応したら「上がった」とみなす
//   rises   : パルスカウンター（ハードウェア）が数えた立ち上がり。ごく短いパルスも数える
//   high_us : 割り込みで測った High の長さ（最も長いもの）
//   max_mv  : ADC で測った最大の電圧。High とは言えない中途半端な電圧も見つける（約 60 µs より長いもの）
//
// USB シリアルのコマンド:
//   W GET            今の値を表示
//   W RESET          記録を 0 に戻す
//   W PULL <0|1>     内蔵のプルアップ（約 45 kΩ）を付ける。外付けの 10 kΩ があるかを調べるため
//   W SELFTEST       配線なしで、数える仕組みが働くかを確かめる
#include <Arduino.h>
#include <driver/gpio.h>
#include <driver/pulse_cnt.h>
#include <esp_adc/adc_cali_scheme.h>
#include <esp_adc/adc_oneshot.h>
#include <esp_timer.h>
#include "../common/board_info.h"

static const gpio_num_t PIN = GPIO_NUM_4;
static const adc_channel_t ADC_CH = ADC_CHANNEL_3;  // GPIO4 = ADC1 の 3 番

static pcnt_unit_handle_t pcnt;
static adc_oneshot_unit_handle_t adc;
static adc_cali_handle_t cali;
static bool ready = false;

static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static int64_t riseAt = -1;                 // High の間だけ、上がった時刻 [µs]
static uint32_t highMaxUs = 0;
static uint32_t isrRises = 0;
static int maxMv = 0;
static uint32_t samples = 0;
static int64_t resetAt = 0;

static void IRAM_ATTR onEdge() {
  int64_t now = esp_timer_get_time();
  portENTER_CRITICAL_ISR(&mux);
  if (gpio_get_level(PIN)) {
    if (riseAt < 0) riseAt = now;
    isrRises++;
  } else if (riseAt >= 0) {
    uint32_t d = (uint32_t)(now - riseAt);
    if (d > highMaxUs) highMaxUs = d;
    riseAt = -1;
  }
  portEXIT_CRITICAL_ISR(&mux);
}

static void resetAll() {
  portENTER_CRITICAL(&mux);
  highMaxUs = isrRises = samples = 0;
  maxMv = 0;
  resetAt = esp_timer_get_time();
  riseAt = gpio_get_level(PIN) ? resetAt : -1;
  portEXIT_CRITICAL(&mux);
  pcnt_unit_clear_count(pcnt);
}

static void sampleAdc() {
  int mv = 0;
  if (adc_oneshot_get_calibrated_result(adc, cali, ADC_CH, &mv) != ESP_OK) return;
  portENTER_CRITICAL(&mux);
  if (mv > maxMv) maxMv = mv;
  samples++;
  portEXIT_CRITICAL(&mux);
}

static void report(const char *tag) {
  int hw = 0, mv = 0;
  pcnt_unit_get_count(pcnt, &hw);
  adc_oneshot_get_calibrated_result(adc, cali, ADC_CH, &mv);
  int64_t now = esp_timer_get_time();
  portENTER_CRITICAL(&mux);
  uint32_t high = highMaxUs, r = isrRises, n = samples;
  if (riseAt >= 0 && (uint32_t)(now - riseAt) > high) high = (uint32_t)(now - riseAt);
  int peak = maxMv;
  int64_t since = now - resetAt;
  portEXIT_CRITICAL(&mux);
  Serial.printf("OK W %s level=%d rises=%d isr_rises=%lu high_us=%lu mv=%d max_mv=%d adc_n=%lu ms=%lld\n", tag,
                gpio_get_level(PIN), hw, (unsigned long)r, (unsigned long)high, mv, peak, (unsigned long)n,
                (long long)(since / 1000));
}

static void selfTest() {
  // 配線していないピンを、内蔵のプルアップ・プルダウンで上げ下げする
  gpio_set_pull_mode(PIN, GPIO_PULLDOWN_ONLY);
  delay(5);
  resetAll();
  for (int i = 0; i < 100; i++) sampleAdc();
  report("SELFTEST_LOW");
  for (int i = 0; i < 20; i++) {
    gpio_set_pull_mode(PIN, GPIO_PULLUP_ONLY);
    delayMicroseconds(200);
    sampleAdc();
    gpio_set_pull_mode(PIN, GPIO_PULLDOWN_ONLY);
    delayMicroseconds(200);
  }
  report("SELFTEST_20");
  gpio_set_pull_mode(PIN, GPIO_FLOATING);
  resetAll();
}

static bool onLine(const char *line) {
  if (strncmp(line, "W ", 2)) return handleCommonCommand(line);
  const char *c = line + 2;
  if (!ready) {
    Serial.println("ERR W init failed");
  } else if (!strcmp(c, "GET")) {
    report("GET");
  } else if (!strcmp(c, "RESET")) {
    resetAll();
    report("RESET");
  } else if (!strcmp(c, "PULL 1") || !strcmp(c, "PULL 0")) {
    gpio_set_pull_mode(PIN, c[5] == '1' ? GPIO_PULLUP_ONLY : GPIO_FLOATING);
    delay(5);
    report("PULL");
  } else if (!strcmp(c, "SELFTEST")) {
    selfTest();
  } else {
    Serial.println("ERR W usage: W GET|RESET|PULL <0|1>|SELFTEST");
  }
  return true;
}

static bool begin() {
  adc_oneshot_unit_init_cfg_t uc = {};
  uc.unit_id = ADC_UNIT_1;
  if (adc_oneshot_new_unit(&uc, &adc) != ESP_OK) return false;
  adc_oneshot_chan_cfg_t cc = {};
  cc.atten = ADC_ATTEN_DB_12;
  cc.bitwidth = ADC_BITWIDTH_12;
  if (adc_oneshot_config_channel(adc, ADC_CH, &cc) != ESP_OK) return false;
  adc_cali_curve_fitting_config_t lc = {};
  lc.unit_id = ADC_UNIT_1;
  lc.chan = ADC_CH;
  lc.atten = ADC_ATTEN_DB_12;
  lc.bitwidth = ADC_BITWIDTH_12;
  if (adc_cali_create_scheme_curve_fitting(&lc, &cali) != ESP_OK) return false;

  pcnt_unit_config_t pc = {};
  pc.low_limit = -1;
  pc.high_limit = 30000;
  if (pcnt_new_unit(&pc, &pcnt) != ESP_OK) return false;
  pcnt_chan_config_t ch = {};
  ch.edge_gpio_num = PIN;
  ch.level_gpio_num = -1;
  pcnt_channel_handle_t h;
  if (pcnt_new_channel(pcnt, &ch, &h) != ESP_OK) return false;
  pcnt_channel_set_edge_action(h, PCNT_CHANNEL_EDGE_ACTION_INCREASE, PCNT_CHANNEL_EDGE_ACTION_HOLD);
  if (pcnt_unit_enable(pcnt) != ESP_OK || pcnt_unit_start(pcnt) != ESP_OK) return false;

  attachInterrupt(PIN, onEdge, CHANGE);
  // 相手の線に影響しないよう、内蔵のプルアップ・プルダウンは外す。ADC の設定で切れた入力も有効に戻す
  gpio_set_pull_mode(PIN, GPIO_FLOATING);
  gpio_input_enable(PIN);
  resetAll();
  return true;
}

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);
  delay(1500);
  printBoardInfo();
  ready = begin();
  Serial.printf("[watch] %s: pin=GPIO%d\n", ready ? "ready" : "FAILED", (int)PIN);
}

void loop() {
  serviceSerial(onLine);
  if (!ready) {
    delay(10);
    return;
  }
  for (int i = 0; i < 50; i++) sampleAdc();
  static uint32_t last = 0;
  if (millis() - last >= 5) {  // ほかの処理に時間を渡す（ウォッチドッグのため）
    last = millis();
    yield();
  }
}
