#include "ina.h"
#include <Arduino.h>
#include <driver/i2c_master.h>
#include <math.h>
#include "params.h"

namespace ina {

static const int TIMEOUT_MS = 5;
static const uint8_t ADDRS[] = {0x40, 0x41, 0x44, 0x45};  // A0・A1 が GND か VS のとき。モジュールの多くは 0x40
enum Reg : uint8_t { CONFIG = 0x00, SHUNT = 0x01, BUS = 0x02, MAKER = 0xFE, DIE = 0xFF };
// 16 回の平均、1 回 1.1 ms（電圧・電流とも）、測り続ける。1 組の値が出るまで約 35 ms。PWM（50 µs）の脈は平均される
static const uint16_t SETTING = 0x4527;
static const uint32_t READ_MS = 40, FIND_MS = 2000, STALE_MS = 500, TEST_MS = 3000;

static i2c_master_bus_handle_t bus = nullptr;
static i2c_master_dev_handle_t dev = nullptr;

// 読み取りのタスク（コア 0）が書き、loop()（コア 1）が読む。mux で守る
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static float sumI = 0, sumV = 0, sumP = 0, peak = 0;
static uint32_t count = 0, lastMs = 0;
static Bus last = {};
static float testMv = 0, testV = 0;
static uint32_t testAt = 0;
static bool testing = false;

static bool readReg(uint8_t reg, uint16_t &v) {
  uint8_t b[2];
  if (i2c_master_transmit_receive(dev, &reg, 1, b, 2, TIMEOUT_MS) != ESP_OK) return false;
  v = b[0] << 8 | b[1];
  return true;
}

static bool writeReg(uint8_t reg, uint16_t v) {
  uint8_t b[3] = {reg, (uint8_t)(v >> 8), (uint8_t)v};
  return i2c_master_transmit(dev, b, 3, TIMEOUT_MS) == ESP_OK;
}

static bool find() {
  for (uint8_t a : ADDRS) {
    if (dev) i2c_master_bus_rm_device(dev);
    dev = nullptr;
    if (i2c_master_probe(bus, a, TIMEOUT_MS) != ESP_OK) continue;
    i2c_device_config_t c = {};
    c.dev_addr_length = I2C_ADDR_BIT_LEN_7;
    c.device_address = a;
    c.scl_speed_hz = 400000;
    uint16_t maker = 0, die = 0;
    if (i2c_master_bus_add_device(bus, &c, &dev) != ESP_OK) continue;
    if (readReg(MAKER, maker) && maker == 0x5449 && readReg(DIE, die) && writeReg(CONFIG, SETTING)) {
      Serial.printf("[ground] INA226 found at 0x%02X (die %04X)\n", a, die);
      return true;
    }
  }
  return false;
}

// 電流が通る抵抗 [mΩ]。外付けのシャントと、モジュールの抵抗の並列
static float ohms() {
  float ext = prm::SHUNT_A > 0 ? 75 / prm::SHUNT_A : 0, own = prm::R_INA;
  return ext <= 0 ? own : own <= 0 ? ext : ext * own / (ext + own);
}

static void add(float mv, float v) {
  float r = ohms(), i = r > 0 ? mv / r * prm::I_BUS_CAL : 0;
  portENTER_CRITICAL(&mux);
  sumI += i, sumV += v, sumP += i * v;
  if (fabsf(i) >= fabsf(peak)) peak = i;
  count++;
  lastMs = millis();
  portEXIT_CRITICAL(&mux);
}

static void task(void *) {
  i2c_master_bus_config_t c = {};
  c.i2c_port = I2C_NUM_0;
  c.sda_io_num = (gpio_num_t)PIN_SDA;
  c.scl_io_num = (gpio_num_t)PIN_SCL;
  c.clk_source = I2C_CLK_SRC_DEFAULT;
  c.glitch_ignore_cnt = 7;
  c.flags.enable_internal_pullup = true;
  bool ready = i2c_new_master_bus(&c, &bus) == ESP_OK, found = false;
  int bad = 0;
  uint32_t findAt = 0;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(READ_MS));
    portENTER_CRITICAL(&mux);
    bool t = testing && millis() - testAt < TEST_MS;
    float mv = testMv, v = testV;
    portEXIT_CRITICAL(&mux);
    if (t) {
      add(mv, v);
      continue;
    }
    if (!ready) continue;
    if (!found) {
      if (findAt && millis() - findAt < FIND_MS) continue;
      findAt = millis();
      found = find();
      bad = 0;
      continue;
    }
    uint16_t s, b;
    if (readReg(SHUNT, s) && readReg(BUS, b)) {
      bad = 0;
      add((int16_t)s * 2.5e-3f, b * 1.25e-3f);
    } else if (++bad >= 5) {
      Serial.println("[ground] INA226 lost");
      found = false;
      i2c_master_bus_reset(bus);
    }
  }
}

// I2C の割り込みは、用意したコアで動く。コア 1 の PWM の割り込みを待たせないよう、コア 0 のタスクの中で用意する。優先度は無線より低い
void begin() { xTaskCreatePinnedToCore(task, "ina", 4096, nullptr, 1, nullptr, 0); }

Bus take() {
  portENTER_CRITICAL(&mux);
  if (count) {
    last.i = sumI / count, last.v = sumV / count, last.p = sumP / count, last.iMax = peak;
    sumI = sumV = sumP = peak = 0;
    count = 0;
  }
  Bus r = last;
  uint32_t at = lastMs;
  portEXIT_CRITICAL(&mux);
  r.ok = at && millis() - at < STALE_MS;
  if (!r.ok) r.i = r.iMax = r.v = r.p = 0;
  return r;
}

void test(float mv, float v) {
  portENTER_CRITICAL(&mux);
  testMv = mv, testV = v, testAt = millis(), testing = true;
  portEXIT_CRITICAL(&mux);
}

}  // namespace ina
