#include "adc.h"
#include <Arduino.h>
#include <esp_adc/adc_continuous.h>

namespace adc {

static const uint32_t RATE = 72000;  // 6 個の合計 [回/s]（上限は約 83000）。1 個あたり 1 ms に 12 回
static const int SCANS = 6;          // 1 回の平均に使う回数（0.5 ms 分）
static const uint32_t FRAME = N * SCANS * sizeof(adc_digi_output_data_t);

static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static uint32_t sum[N], cnt[N], doneUs = 0;
static bool have = false;
static adc_continuous_handle_t h = nullptr;
static bool running = false;
static volatile bool held = false;
static int8_t slot[16];  // ADC1 の何番か → 何個目のセンサーか

static bool IRAM_ATTR onFrame(adc_continuous_handle_t, const adc_continuous_evt_data_t *e, void *) {
  uint32_t s[N] = {}, n[N] = {}, now = micros();
  const adc_digi_output_data_t *d = (const adc_digi_output_data_t *)e->conv_frame_buffer;
  for (uint32_t i = 0; i < e->size / sizeof(*d); i++) {
    int k = slot[d[i].type2.channel];
    if (k < 0 || d[i].type2.unit) continue;
    s[k] += d[i].type2.data;
    n[k]++;
  }
  for (int k = 0; k < N; k++)
    if (!n[k]) return false;
  portENTER_CRITICAL_ISR(&mux);
  memcpy(sum, s, sizeof(s));
  memcpy(cnt, n, sizeof(n));
  doneUs = now;
  have = true;
  portEXIT_CRITICAL_ISR(&mux);
  return false;
}

bool begin() {
  adc_digi_pattern_config_t pat[N] = {};
  memset(slot, -1, sizeof(slot));
  for (int k = 0; k < N; k++) {
    adc_unit_t unit;
    adc_channel_t ch;
    if (adc_continuous_io_to_channel(PINS[k], &unit, &ch) != ESP_OK || unit != ADC_UNIT_1) return false;
    slot[ch] = k;
    pat[k].atten = ADC_ATTEN_DB_12;
    pat[k].channel = ch;
    pat[k].unit = unit;
    pat[k].bit_width = SOC_ADC_DIGI_MAX_BITWIDTH;
  }
  adc_continuous_handle_cfg_t hc = {};
  hc.max_store_buf_size = FRAME * 4;
  hc.conv_frame_size = FRAME;
  hc.flags.flush_pool = 1;  // 値は onFrame() で受け取る。たまった古い値は、読まずに捨てさせる
  adc_continuous_config_t c = {};
  c.pattern_num = N;
  c.adc_pattern = pat;
  c.sample_freq_hz = RATE;
  c.conv_mode = ADC_CONV_SINGLE_UNIT_1;
  adc_continuous_evt_cbs_t cb = {};
  cb.on_conv_done = onFrame;
  if (adc_continuous_new_handle(&hc, &h) == ESP_OK && adc_continuous_config(h, &c) == ESP_OK &&
      adc_continuous_register_event_callbacks(h, &cb, nullptr) == ESP_OK)
    return true;
  h = nullptr;
  return false;
}

void IRAM_ATTR run(bool want) {
  want = want && h && !held;
  if (want == running) return;
  if (want) {
    portENTER_CRITICAL(&mux);
    have = false;  // 前に動かしたときの値は使わない
    portEXIT_CRITICAL(&mux);
    running = adc_continuous_start(h) == ESP_OK;
  } else {
    adc_continuous_stop(h);
    running = false;
  }
}

void hold(bool on) {
  held = on;
  if (on) delay(10);  // 1 ms ごとの処理が止めるのを待つ
}

bool IRAM_ATTR read(float *mv, uint32_t &us) {
  uint32_t s[N], n[N];
  portENTER_CRITICAL(&mux);
  bool ok = have;
  memcpy(s, sum, sizeof(s));
  memcpy(n, cnt, sizeof(n));
  us = doneUs - 1000000 / (RATE / N) * SCANS / 2;
  portEXIT_CRITICAL(&mux);
  // 正確な電圧への換算はしない。中心と振れは校正で決めるので、おおよその値でよい
  for (int k = 0; ok && k < N; k++) mv[k] = s[k] * (3100 / 4095.0f) / n[k];
  return ok;
}

}  // namespace adc
