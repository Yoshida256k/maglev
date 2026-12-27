#include "status_led.h"
#include <Arduino.h>
#ifdef LED_NANO
#include <driver/gpio.h>
#endif

namespace led {

static const char *COLORS[] = {"off", "red", "green", "yellow", "blue", "purple", "cyan", "white"};
static const char *BLINKS[] = {"on", "slow", "fast"};
static Color color = WHITE;
static Blink blink = STEADY;
static int written = -1;        // 今 LED に出ている色。-1 = まだ
static uint32_t testAt = 0;     // LED TEST を始めた時刻。0 = していない

#ifdef LED_NANO
static const gpio_num_t PINS[3] = {GPIO_NUM_46, GPIO_NUM_0, GPIO_NUM_45};  // 赤・緑・青

static void write(int c) {
  for (int i = 0; i < 3; i++) gpio_set_level(PINS[i], (c >> i & 1) ? 0 : 1);
}

void begin() {
  gpio_config_t g = {};
  for (int i = 0; i < 3; i++) {
    g.pin_bit_mask |= 1ull << PINS[i];
    gpio_set_level(PINS[i], 1);
  }
  g.mode = GPIO_MODE_OUTPUT_OD;  // High は出さない。外から GND につながれても、電流が流れない
  gpio_config(&g);
  write(written = WHITE);
}
#else
static const int PIN = 48, LEVEL = 10;  // 明るさ（最大 255）。まぶしいので暗くする

static void write(int c) { rgbLedWrite(PIN, c & 1 ? LEVEL : 0, c & 2 ? LEVEL : 0, c & 4 ? LEVEL : 0); }

void begin() { write(written = WHITE); }
#endif

void show(Color c, Blink b) {
  color = c;
  blink = b;
  uint32_t now = millis();
  int want = b == STEADY || now % (b == SLOW ? 1000 : 200) < (b == SLOW ? 500 : 100) ? c : DARK;
  if (testAt) {
    uint32_t t = now - testAt;
    if (t < 3000) want = t < 1000 ? RED : t < 2000 ? GREEN : BLUE;
    else testAt = 0;
  }
  if (want != written) write(written = want);
}

bool handleLine(const char *line) {
  if (!strcmp(line, "LED TEST")) testAt = millis() | 1;
  else if (strcmp(line, "LED")) return false;
  Serial.printf("OK LED color=%s blink=%s\n", COLORS[color], BLINKS[blink]);
  return true;
}

}  // namespace led
