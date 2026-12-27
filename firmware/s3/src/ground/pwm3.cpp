#include "pwm3.h"
#include <Arduino.h>
#include <driver/gpio.h>
#include <driver/mcpwm_prelude.h>
#include <esp_cpu.h>
#include <esp_rom_sys.h>
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <math.h>
#include <soc/gpio_reg.h>
#include "console.h"

namespace pwm3 {

static const int LUT_BITS = 10, LUT_SIZE = 1 << LUT_BITS;
static const uint32_t PH_120 = 0x55555555u;                 // 32 ビット位相の 120°
static const uint32_t LOOP_TIMEOUT = CARRIER_HZ / 10;       // 100 ms
static const uint32_t CPU_PER_CARRIER = 240000000 / CARRIER_HZ;

static int16_t sinLut[LUT_SIZE];
static mcpwm_timer_handle_t timer;
static mcpwm_oper_handle_t oper[3];
static mcpwm_cmpr_handle_t cmpr[3];
static mcpwm_gen_handle_t gen[3];
static const int PINS[3] = {PIN_U, PIN_V, PIN_W};

// ---- 割り込みと共有 ----
static volatile bool active = false;     // SD を High にしている
static volatile bool sine = false;       // 正弦波を計算して出す
static volatile uint32_t angle = 0, step = 0;  // step は足すだけなので、負の値もそのまま入る
static volatile uint32_t sinceKick[BEATS] = {0, 0};
static volatile int32_t amp = 0;         // Q15
static volatile Trip tripped = TRIP_NONE;
static volatile uint32_t tripAt = 0;
static uint32_t stCount, stExecMax, stPeriodMax, stLast;
static uint64_t stExecSum, stElapsed;
static bool stHaveLast = false;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

// ---- リセットをまたぐ記録 ----
enum Crash : uint32_t { CRASH_NONE, CRASH_LOOP, CRASH_WDT, CRASH_PANIC };
static const uint32_t MAGIC = 0x4D474C56;
static RTC_NOINIT_ATTR uint32_t crashMagic, crashFlags, crashSd;

static inline void IRAM_ATTR sdLow() { REG_WRITE(GPIO_OUT_W1TC_REG, 1u << PIN_SD); }
static inline uint32_t IRAM_ATTR sdLevel() { return (REG_READ(GPIO_IN_REG) >> PIN_SD) & 1; }

static void IRAM_ATTR noteCrash(Crash c) {
  if (crashMagic != MAGIC) crashFlags = crashSd = 0;
  crashMagic = MAGIC;
  crashFlags |= 1u << c;
  if (sdLevel()) crashSd |= 1u << c;  // 止めたはずなのに High
}

void IRAM_ATTR hardStop() {
  sdLow();  // 必ず先
  active = false;
  sine = false;
  amp = 0;
  step = 0;
  for (auto g : gen)
    if (g) mcpwm_generator_set_force_level(g, 0, true);
}

static void IRAM_ATTR tripStop(Trip why) {
  hardStop();
  if (tripped == TRIP_NONE) tripped = why;
}

static void IRAM_ATTR estopIsr() {
  sdLow();
  tripAt = esp_cpu_get_cycle_count();
  tripStop(TRIP_ESTOP);
}

static void IRAM_ATTR ocIsr() {
  sdLow();
  tripAt = esp_cpu_get_cycle_count();
  tripStop(TRIP_OC);
}

static void IRAM_ATTR onPanic(arduino_panic_info_t *, void *) {
  sdLow();
  esp_rom_delay_us(1);
  noteCrash(CRASH_PANIC);
}

static inline int32_t IRAM_ATTR sinQ15(uint32_t ph) { return sinLut[ph >> (32 - LUT_BITS)]; }

static inline uint32_t IRAM_ATTR toCc(int32_t v) {  // v: Q15（-1〜1）
  int32_t cc = (int32_t)((PEAK * (uint32_t)(32768 + v)) >> 16);  // 4000 × 65536 は 32 ビットに収まる
  if (cc < (int32_t)CC_MIN) cc = CC_MIN;
  if (cc > (int32_t)CC_MAX) cc = CC_MAX;
  return (uint32_t)cc;
}

// 三角波の谷ごと（50 µs）に呼ばれる。書いた値は次の谷で 3 相同時に反映される。整数だけで計算する
static bool IRAM_ATTR onCarrier(mcpwm_timer_handle_t, const mcpwm_timer_event_data_t *, void *) {
  uint32_t t0 = esp_cpu_get_cycle_count();
  if (stHaveLast) {
    uint32_t p = t0 - stLast;
    if (p > stPeriodMax) stPeriodMax = p;
    stElapsed += p;
  }
  stLast = t0;
  stHaveLast = true;

  if (active) {
    for (int i = 0; i < BEATS; i++) {
      uint32_t n = sinceKick[i] + 1;
      sinceKick[i] = n;
      if (n > LOOP_TIMEOUT) {
        tripStop(TRIP_LOOP);
        noteCrash(CRASH_LOOP);
      }
    }
  }
  if (sine) {
    uint32_t th = angle + step;
    angle = th;
    int32_t m = amp;
    mcpwm_comparator_set_compare_value(cmpr[0], toCc((m * sinQ15(th)) >> 15));
    mcpwm_comparator_set_compare_value(cmpr[1], toCc((m * sinQ15(th - PH_120)) >> 15));
    mcpwm_comparator_set_compare_value(cmpr[2], toCc((m * sinQ15(th + PH_120)) >> 15));
  }

  uint32_t e = esp_cpu_get_cycle_count() - t0;
  if (e > stExecMax) stExecMax = e;
  stExecSum += e;
  stCount++;
  return false;
}

void safePins() {
  sdLow();  // 出力に切り替える前に Low を書いておく
  gpio_config_t c = {};
  c.pin_bit_mask = 1ull << PIN_SD;
  c.mode = GPIO_MODE_INPUT_OUTPUT;  // 実際のレベルを読めるように入力も有効にする
  c.pull_down_en = GPIO_PULLDOWN_ENABLE;
  gpio_config(&c);
  for (int p : PINS) {
    gpio_set_level((gpio_num_t)p, 0);
    c.pin_bit_mask = 1ull << p;
    gpio_config(&c);
  }
  pinMode(PIN_ESTOP, INPUT_PULLUP);
  pinMode(PIN_OC, INPUT_PULLUP);
}

#define TRY(x)                                                              \
  do {                                                                      \
    esp_err_t e_ = (x);                                                     \
    if (e_ != ESP_OK) {                                                     \
      Serial.printf("[ground] pwm3: %s: %s\n", #x, esp_err_to_name(e_));    \
      hardStop();                                                           \
      return false;                                                         \
    }                                                                       \
  } while (0)

bool begin() {
  for (int i = 0; i < LUT_SIZE; i++) sinLut[i] = (int16_t)lround(32767.0 * sin(2.0 * M_PI * i / LUT_SIZE));

  mcpwm_timer_config_t tc = {};
  tc.group_id = 0;
  tc.clk_src = MCPWM_TIMER_CLK_SRC_DEFAULT;
  tc.resolution_hz = TIMER_HZ;
  tc.count_mode = MCPWM_TIMER_COUNT_MODE_UP_DOWN;
  tc.period_ticks = PEAK * 2;
  tc.intr_priority = 3;
  TRY(mcpwm_new_timer(&tc, &timer));

  // 3 相とも同じタイマーにつなぐので、キャリアは必ずそろう
  for (int i = 0; i < 3; i++) {
    mcpwm_operator_config_t oc = {};
    oc.group_id = 0;
    TRY(mcpwm_new_operator(&oc, &oper[i]));
    TRY(mcpwm_operator_connect_timer(oper[i], timer));
    mcpwm_comparator_config_t cc = {};
    cc.flags.update_cmp_on_tez = true;
    TRY(mcpwm_new_comparator(oper[i], &cc, &cmpr[i]));
    TRY(mcpwm_comparator_set_compare_value(cmpr[i], PEAK / 2));
    mcpwm_generator_config_t gc = {};
    gc.gen_gpio_num = PINS[i];
    TRY(mcpwm_new_generator(oper[i], &gc, &gen[i]));
    TRY(mcpwm_generator_set_force_level(gen[i], 0, true));
    // 谷を中心に High。比較値が大きいほど duty が大きい
    TRY(mcpwm_generator_set_action_on_compare_event(
        gen[i], MCPWM_GEN_COMPARE_EVENT_ACTION(MCPWM_TIMER_DIRECTION_UP, cmpr[i], MCPWM_GEN_ACTION_LOW)));
    TRY(mcpwm_generator_set_action_on_compare_event(
        gen[i], MCPWM_GEN_COMPARE_EVENT_ACTION(MCPWM_TIMER_DIRECTION_DOWN, cmpr[i], MCPWM_GEN_ACTION_HIGH)));
    TRY(gpio_input_enable((gpio_num_t)PINS[i]));  // 自己検証（pwm_probe）で読み戻すため
  }
  mcpwm_timer_event_callbacks_t cb = {};
  cb.on_empty = onCarrier;
  TRY(mcpwm_timer_register_event_callbacks(timer, &cb, nullptr));
  TRY(mcpwm_timer_enable(timer));
  TRY(mcpwm_timer_start_stop(timer, MCPWM_TIMER_START_NO_STOP));

  attachInterrupt(PIN_ESTOP, estopIsr, FALLING);
  attachInterrupt(PIN_OC, ocIsr, FALLING);
  // 異常終了・再起動でも、まず SD を Low にする
  set_arduino_panic_handler(onPanic, nullptr);
  esp_register_shutdown_handler(hardStop);
  return true;
}
#undef TRY

bool IRAM_ATTR enableLow() {
  bool ok = false;
  portENTER_CRITICAL(&mux);  // 確認と SD = High の間に非常停止の割り込みが入らないように
  if (gen[2] && tripped == TRIP_NONE && !estopPressed() && !ocActive()) {
    sine = false;
    for (auto &n : sinceKick) n = 0;
    active = true;
    REG_WRITE(GPIO_OUT_W1TS_REG, 1u << PIN_SD);
    ok = true;
  }
  portEXIT_CRITICAL(&mux);
  return ok;
}

bool IRAM_ATTR startSine() {
  bool ok = false;
  portENTER_CRITICAL(&mux);
  if (active && tripped == TRIP_NONE) {
    angle = 0;
    amp = 0;
    step = 0;
    for (int i = 0; i < 3; i++) {
      mcpwm_comparator_set_compare_value(cmpr[i], PEAK / 2);
      mcpwm_generator_set_force_level(gen[i], -1, true);
    }
    sine = true;
    ok = true;
  }
  portEXIT_CRITICAL(&mux);
  return ok;
}

void IRAM_ATTR setWave(int32_t s, int32_t mQ15) {
  portENTER_CRITICAL(&mux);
  if (sine) {
    step = (uint32_t)s;
    amp = mQ15;
  }
  portEXIT_CRITICAL(&mux);
}

void IRAM_ATTR setTheta(uint32_t th) {
  portENTER_CRITICAL(&mux);
  if (sine) angle = th;
  portEXIT_CRITICAL(&mux);
}

void IRAM_ATTR setVector(uint32_t th, int32_t s, int32_t mQ15) {
  portENTER_CRITICAL(&mux);
  if (sine) {
    angle = th;
    step = (uint32_t)s;
    amp = mQ15;
  }
  portEXIT_CRITICAL(&mux);
}

uint32_t IRAM_ATTR theta() { return angle; }
void IRAM_ATTR kick(Beat who) { sinceKick[who] = 0; }
Trip IRAM_ATTR trip() { return tripped; }
void clearTrip() { tripped = TRIP_NONE; }
uint32_t tripCycle() { return tripAt; }
bool IRAM_ATTR sdHigh() { return sdLevel(); }
void dropSd() { sdLow(); }
bool IRAM_ATTR sdHeldLow() {
  portENTER_CRITICAL(&mux);  // 2 つを読む間に、止める割り込みが入らないように
  bool low = active && !sdLevel();
  portEXIT_CRITICAL(&mux);
  return low;
}
bool IRAM_ATTR ocActive() { return !((REG_READ(GPIO_IN_REG) >> PIN_OC) & 1); }
bool IRAM_ATTR estopPressed() { return !((REG_READ(GPIO_IN_REG) >> PIN_ESTOP) & 1); }

IsrStats takeStats() {
  portENTER_CRITICAL(&mux);
  // 経過時間から求めた回数との差が、抜けた回数（遅れて呼ばれただけのものは数えない）
  int32_t expected = (int32_t)((stElapsed + CPU_PER_CARRIER / 2) / CPU_PER_CARRIER);
  int32_t missed = expected - (int32_t)stCount;
  IsrStats s = {stCount, missed > 0 ? (uint32_t)missed : 0, stCount ? (uint32_t)(stExecSum / stCount) : 0,
                stExecMax, stPeriodMax};
  stCount = stExecMax = stPeriodMax = 0;
  stExecSum = stElapsed = 0;
  portEXIT_CRITICAL(&mux);
  return s;
}

static uint32_t lastFlags = 0, lastSd = 0;

void loadLastCrash() {
  if (crashMagic == MAGIC) {
    lastFlags = crashFlags;
    lastSd = crashSd;
  }
  crashMagic = crashFlags = crashSd = 0;
}

void printLastCrash() {
  out.printf("OK INV CRASH loop_stop=%d wdt=%d panic=%d sd_after_stop=%s\n", !!(lastFlags & (1u << CRASH_LOOP)),
                !!(lastFlags & (1u << CRASH_WDT)), !!(lastFlags & (1u << CRASH_PANIC)),
                !lastFlags ? "-" : lastSd ? "HIGH(NG)" : "low");
}

}  // namespace pwm3

// ウォッチドッグの割り込みから呼ばれる（この後パニック → 再起動）
extern "C" void IRAM_ATTR esp_task_wdt_isr_user_handler(void) {
  pwm3::sdLow();
  esp_rom_delay_us(1);
  pwm3::noteCrash(pwm3::CRASH_WDT);
}
