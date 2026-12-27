// IMU GET        今の値を表示（1 秒ごとの集計）
// IMU CAL        台車を止めて平らに置き、上の向きと角速度の 0 点を測って保存する（約 1 秒）
// IMU ZERO       向き yaw を 0 に戻す
// IMU R <mm>     円のコースの半径。FWD が上から見て時計回りなら負の値にする。直線では 0
// IMU 1 / IMU 0  マーカーを読めない間の位置をつなぐのに使う / 使わない
#include "imu.h"
#include <Arduino.h>
#include <Preferences.h>
#include <driver/i2c_master.h>  // Arduino の Wire.h は、Windows では lib/protocol/wire.h と区別できないので使わない
#include <math.h>
#include "reply.h"
#include "sim.h"

namespace imu {

struct Raw { int16_t acc[3], temp, gyro[3]; };

static const int TIMEOUT_MS = 5;
static i2c_master_bus_handle_t bus = nullptr;
static i2c_master_dev_handle_t dev = nullptr;

static bool openBus() {
  i2c_master_bus_config_t c = {};
  c.i2c_port = I2C_NUM_0;
  c.sda_io_num = (gpio_num_t)PIN_SDA;
  c.scl_io_num = (gpio_num_t)PIN_SCL;
  c.clk_source = I2C_CLK_SRC_DEFAULT;
  c.glitch_ignore_cnt = 7;
  c.flags.enable_internal_pullup = true;
  return i2c_new_master_bus(&c, &bus) == ESP_OK;
}

static bool select(uint8_t addr) {
  if (dev) i2c_master_bus_rm_device(dev);
  dev = nullptr;
  if (i2c_master_probe(bus, addr, TIMEOUT_MS) != ESP_OK) return false;
  i2c_device_config_t c = {};
  c.dev_addr_length = I2C_ADDR_BIT_LEN_7;
  c.device_address = addr;
  c.scl_speed_hz = 400000;
  return i2c_master_bus_add_device(bus, &c, &dev) == ESP_OK;
}

// ---- ここから MPU6050 だけの部分 ----
static const uint8_t ADDRS[] = {0x68, 0x69};  // AD0 = Low / High
static const float DPS = 1 / 16.4f, G = 1 / 8192.0f;  // ±2000 °/s、±4 g のときの 1 目盛り
static uint8_t who = 0;

static bool writeReg(uint8_t reg, uint8_t v) {
  uint8_t b[2] = {reg, v};
  return i2c_master_transmit(dev, b, 2, TIMEOUT_MS) == ESP_OK;
}

static bool readReg(uint8_t reg, uint8_t *buf, size_t n) {
  return i2c_master_transmit_receive(dev, &reg, 1, buf, n, TIMEOUT_MS) == ESP_OK;
}

static bool chipStart() {
  for (uint8_t a : ADDRS) {
    who = 0;
    if (!select(a) || !readReg(0x75, &who, 1)) continue;
    // 0x68 = MPU6050。0x70・0x71 = MPU6500・9250（MPU6050 として売られていることがある。使う所は同じ）
    if (who != 0x68 && who != 0x70 && who != 0x71) continue;
    writeReg(0x6B, 0x80);  // 最初の状態に戻す
    delay(100);
    bool ok = writeReg(0x6B, 0x01);  // 起こす。時計はジャイロのものを使う
    delay(30);
    ok = ok && writeReg(0x19, 0) && writeReg(0x1A, 2);  // 1 kHz、フィルター 約 95 Hz
    ok = ok && writeReg(0x1B, 3 << 3) && writeReg(0x1C, 1 << 3);  // ±2000 °/s（30 km/h で約 1000 °/s）、±4 g
    if (who != 0x68) ok = ok && writeReg(0x1D, 2);  // MPU6500 系は、加速度のフィルターが別
    delay(20);
    if (ok) return true;
  }
  return false;
}

static bool chipRead(Raw &r) {
  uint8_t b[14];
  if (!readReg(0x3B, b, sizeof(b))) return false;
  int16_t v[7];
  bool any = false;
  for (int i = 0; i < 7; i++) v[i] = (int16_t)(b[2 * i] << 8 | b[2 * i + 1]), any |= v[i] != 0;
  r = {{v[0], v[1], v[2]}, v[3], {v[4], v[5], v[6]}};
  return any;  // 全部 0 は、電源が落ちて最初の状態に戻ったとき
}

// 測る範囲の設定が残っているか（電源が一瞬落ちると、±250 °/s に戻って値が 8 倍になる）
static bool chipOk() {
  uint8_t b[2];
  return readReg(0x1B, b, 2) && b[0] == 3 << 3 && b[1] == 1 << 3;
}

static float tempC(int16_t t) { return who == 0x68 ? t / 340.0f + 36.53f : t / 333.87f + 21; }
// ---- ここまで MPU6050 だけの部分 ----

struct Cfg {
  float up[3] = {0, 0, 1};  // センサーから見た「上」の向き。どの向きに取り付けてもよいように、重力から決める
  float bias = 0;           // 止まっているときの角速度 [°/s]
  float radius = 0;         // [mm]。0 = 直線
  bool cal = false, on = false;
};
static Cfg cfg;

// 1 秒ごとの集計
struct Stat {
  int n = 0, clip = 0;
  float acc[3] = {}, gyro[3] = {};  // 平均
  float sdG = 0, sdA = 0, maxG = 0;  // ばらつき（角速度 °/s、加速度 g）、上向きの軸の角速度の最大
  float temp = 0;
  uint32_t us = 0, usMin = 0;  // 1 回の読み取りにかかった時間の平均・最小
};

static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static bool found = false, fresh = false;
static float rate = 0;        // 上向きの軸の角速度 [°/s]。左回りが正。0 点は引いていない
static uint32_t rateUs = 0;
static float accNow[3] = {};  // 今の加速度 [g]
static double yaw = 0;        // [°]。0 点を引いて足し合わせたもの
static Stat last;
static uint32_t windows = 0, errors = 0, starts = 0;
static volatile bool restartWindow = false;

static const uint32_t STALE_US = 10000;

static void task(void *) {
  if (!openBus()) vTaskDelete(nullptr);
  Raw r;
  double sum[6] = {}, sqG = 0, sqA = 0;
  float mxG = 0;
  int n = 0, clip = 0, bad = 0;
  uint32_t prevUs = 0, winUs = 0, usSum = 0, usMin = 0;
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    if (!found) {
      i2c_master_bus_reset(bus);  // 相手が線を Low にしたまま止まっていても、時計を送って放させる
      if (!chipStart()) {
        vTaskDelay(pdMS_TO_TICKS(2000));
        continue;
      }
      portENTER_CRITICAL(&mux);
      found = true;
      starts++;
      portEXIT_CRITICAL(&mux);
      bad = 0;
      prevUs = 0;
      restartWindow = true;
      wake = xTaskGetTickCount();
    }
    // 1 回の読み取りは 0.5〜1.3 ms（2026-12-27 に実測）。フィルターが約 95 Hz なので、2 ms ごとで足りる
    vTaskDelayUntil(&wake, pdMS_TO_TICKS(2));
    if (xTaskGetTickCount() - wake > 1) wake = xTaskGetTickCount();
    if (restartWindow) {
      restartWindow = false;
      n = clip = 0;
      winUs = micros();
      usSum = 0, usMin = UINT32_MAX;
      mxG = 0;
      sqG = sqA = 0;
      for (double &s : sum) s = 0;
    }
    uint32_t t0 = micros();
    bool ok = chipRead(r);
    uint32_t t1 = micros();
    if (ok && n == 250) ok = chipOk();
    if (!ok) {
      portENTER_CRITICAL(&mux);
      errors++;
      if (++bad >= 5) found = fresh = false;  // 抜けた・固まった。最初からつなぎ直す
      portEXIT_CRITICAL(&mux);
      restartWindow = true;
      continue;
    }
    bad = 0;
    float a[3], g[3];
    bool c = false;
    for (int i = 0; i < 3; i++) {
      a[i] = r.acc[i] * G, g[i] = r.gyro[i] * DPS;
      c |= abs(r.gyro[i]) > 32700;
    }
    clip += c;
    portENTER_CRITICAL(&mux);
    float w = g[0] * cfg.up[0] + g[1] * cfg.up[1] + g[2] * cfg.up[2];
    rate = w;
    rateUs = t1;
    for (int i = 0; i < 3; i++) accNow[i] = a[i];
    fresh = !c;  // 振り切れた値は使わない
    if (prevUs && t1 - prevUs < 50000) yaw += (w - cfg.bias) * ((t1 - prevUs) * 1e-6f);
    portEXIT_CRITICAL(&mux);
    prevUs = t1;
    for (int i = 0; i < 3; i++) sum[i] += a[i], sum[i + 3] += g[i], sqA += a[i] * a[i], sqG += g[i] * g[i];
    mxG = fmaxf(mxG, fabsf(w));
    usSum += t1 - t0;
    usMin = min(usMin, t1 - t0);
    n++;
    if (t1 - winUs >= 1000000) {
      Stat s;
      double vA = sqA / n, vG = sqG / n;
      for (int i = 0; i < 3; i++) {
        s.acc[i] = sum[i] / n, s.gyro[i] = sum[i + 3] / n;
        vA -= (sum[i] / n) * (sum[i] / n), vG -= (sum[i + 3] / n) * (sum[i + 3] / n);
      }
      s.n = n, s.clip = clip, s.maxG = mxG, s.temp = tempC(r.temp);
      s.us = usSum / n, s.usMin = usMin;
      s.sdA = sqrtf(fmaxf(vA / 3, 0)), s.sdG = sqrtf(fmaxf(vG / 3, 0));
      portENTER_CRITICAL(&mux);
      last = s;
      windows++;
      portEXIT_CRITICAL(&mux);
      restartWindow = true;
    }
  }
}

void begin() {
  Preferences p;
  if (p.begin("maglev-imu", true)) {
    Cfg c;
    if (p.getBytesLength("cfg") == sizeof(c) && p.getBytes("cfg", &c, sizeof(c)) == sizeof(c)) cfg = c;
    p.end();
  }
  // コア 0（無線の処理より低い優先度）で動かす。I2C は待つ間も CPU を使うので、位置の計算と同じコア 1 に置くと、
  // 表示とコマンドの返事が 1 秒以上遅れる（2026-12-27 に実測）
  xTaskCreatePinnedToCore(task, "imu", 4096, nullptr, 3, nullptr, 0);
}

static void save() {
  Preferences p;
  if (!p.begin("maglev-imu", false)) return;
  p.putBytes("cfg", &cfg, sizeof(cfg));
  p.end();
}

bool IRAM_ATTR speed(float &mm_s) {
  if (sim::imuOn()) return sim::imuSpeed(mm_s);
  if (sim::on()) return false;  // 模擬走行に、机の上の本物の値を混ぜない
  portENTER_CRITICAL(&mux);
  bool ok = cfg.on && cfg.cal && cfg.radius != 0 && found && fresh && micros() - rateUs < STALE_US;
  mm_s = rate * cfg.radius * ((float)M_PI / 180);
  portEXIT_CRITICAL(&mux);
  return ok;
}

void IRAM_ATTR fill(proto::Sensors &s) {
  portENTER_CRITICAL(&mux);
  s.flags |= (found ? proto::IMU_FOUND : 0) | (cfg.on ? proto::IMU_ON : 0) | (cfg.cal ? proto::IMU_CAL : 0) | (last.clip ? proto::IMU_CLIP : 0);
  s.rate = rate - cfg.bias;
  s.yaw = (float)yaw;
  for (int i = 0; i < 3; i++) s.acc_mg[i] = (int16_t)lroundf(accNow[i] * 1000);
  s.temp_10 = (int16_t)lroundf(last.temp * 10);
  s.imu_errors = errors > 65535 ? 65535 : errors;
  portEXIT_CRITICAL(&mux);
}

bool missing() { return cfg.on && !found; }

static bool calibrate() {
  uint32_t w0 = windows;
  restartWindow = true;
  for (int i = 0; i < 150 && windows == w0; i++) delay(10);
  portENTER_CRITICAL(&mux);
  Stat s = last;
  bool ok = found && windows != w0;
  portEXIT_CRITICAL(&mux);
  if (!ok) return say("ERR IMU not found"), false;
  float a = sqrtf(s.acc[0] * s.acc[0] + s.acc[1] * s.acc[1] + s.acc[2] * s.acc[2]);
  if (s.sdG > 0.5f || s.sdA > 0.03f) return say("ERR IMU moving, keep still (sd=%.2f deg/s, %.3f g)", s.sdG, s.sdA), false;
  if (fabsf(a - 1) > 0.15f) return say("ERR IMU gravity is %.2f g, sensor may be broken", a), false;
  Cfg c = cfg;
  c.bias = 0;
  for (int i = 0; i < 3; i++) c.up[i] = s.acc[i] / a, c.bias += s.gyro[i] * c.up[i];
  c.cal = true;
  portENTER_CRITICAL(&mux);
  cfg = c;
  yaw = 0;
  portEXIT_CRITICAL(&mux);
  save();
  return true;
}

bool handleLine(const char *line) {
  if (strncmp(line, "IMU", 3) || (line[3] && line[3] != ' ')) return false;
  char sub[8] = "GET";
  double x = 0;
  int n = sscanf(line + 3, "%7s %lf", sub, &x);
  if (!strcmp(sub, "CAL")) {
    if (!calibrate()) return true;
  } else if (!strcmp(sub, "ZERO")) {
    portENTER_CRITICAL(&mux);
    yaw = 0;
    portEXIT_CRITICAL(&mux);
  } else if (!strcmp(sub, "R") && n == 2) {
    if (x != 0 && !(fabs(x) >= 100 && fabs(x) <= 5000)) return say("ERR IMU R out of range 100-5000 (or 0)"), true;
    cfg.radius = x;
    save();
  } else if (!strcmp(sub, "1")) {
    if (!cfg.cal) return say("ERR IMU not calibrated"), true;
    if (cfg.radius == 0) return say("ERR IMU set radius first (straight rail does not use IMU)"), true;
    cfg.on = true;
    save();
  } else if (!strcmp(sub, "0")) {
    cfg.on = false;
    save();
  } else if (strcmp(sub, "GET")) {
    return say("ERR IMU usage: IMU 1|0|GET|CAL|ZERO|R <mm>"), true;
  }
  portENTER_CRITICAL(&mux);
  Stat s = last;
  bool f = found;
  double y = yaw;
  uint32_t e = errors, st = starts, w = windows;
  portEXIT_CRITICAL(&mux);
  float m = s.gyro[0] * cfg.up[0] + s.gyro[1] * cfg.up[1] + s.gyro[2] * cfg.up[2];
  // mean・sd・max・clip は、直前の 1 秒の値。mean は 0 点（bias）を引く前
  say("OK IMU found=%d who=%02x on=%d cal=%d r=%.1f win=%lu yaw=%.2f mean=%.3f bias=%.3f sd=%.3f max=%.1f acc=%.3f,%.3f,%.3f asd=%.4f t=%.1f clip=%d err=%lu start=%lu n=%d us=%lu/%lu",
      f, who, cfg.on, cfg.cal, cfg.radius, (unsigned long)w, y, m, cfg.bias, s.sdG, s.maxG, s.acc[0], s.acc[1], s.acc[2],
      s.sdA, s.temp, s.clip, (unsigned long)e, (unsigned long)st, s.n, (unsigned long)s.us, (unsigned long)s.usMin);
  return true;
}

}  // namespace imu
