#include "console.h"
#include "wire.h"

namespace console {

static wire::Reader reader;
static uint32_t dropped = 0;

static void toWire(const char *line, size_t n) {
  if (!wire::send(Serial1, line, n)) dropped++;
}

// USB へはそのまま、線へは 1 行たまったら符号を付けて送る
struct Both : Print {
  char buf[wire::MAX_LINE];
  size_t n = 0;
  size_t write(uint8_t c) override { return write(&c, 1); }
  size_t write(const uint8_t *d, size_t len) override {
    Serial.write(d, len);
    for (size_t i = 0; i < len; i++) {
      if (d[i] == '\n') {
        toWire(buf, n);
        n = 0;
      } else if (d[i] != '\r' && n < sizeof(buf)) {
        buf[n++] = d[i];
      }
    }
    return len;
  }
};
static Both both;

// UART の割り込みは、begin() を呼んだコアで動く。コア 1 の PWM の割り込みを待たせないよう、コア 0 で用意する
static void beginTask(void *done) {
  Serial1.setRxBufferSize(1024);
  Serial1.setTxBufferSize(8192);  // INV GET の全項目が一度に入る大きさ
  Serial1.begin(wire::BAUD, SERIAL_8N1, PIN_RX, PIN_TX);
  xSemaphoreGive((SemaphoreHandle_t)done);
  vTaskDelete(nullptr);
}

void begin() {
  SemaphoreHandle_t done = xSemaphoreCreateBinary();
  xTaskCreatePinnedToCore(beginTask, "uart", 4096, done, 5, nullptr, 0);
  xSemaphoreTake(done, portMAX_DELAY);
  vSemaphoreDelete(done);
}

void poll(void (*onLine)(const char *)) {
  if (reader.read(Serial1)) onLine(reader.buf);  // 1 回に 1 行だけ（serviceSerial と同じ理由）
}

bool reply(bool wire, const char *line, size_t n) {
  if (wire) return wire::send(Serial1, line, n);
  return Serial.write((const uint8_t *)line, n) == n && Serial.write('\n') == 1;
}

void alive() { toWire("[ground] alive", 14); }

void printStatus() {
  Serial.printf("OK UART rx=%lu bad=%lu tx_drop=%lu\n", (unsigned long)reader.good, (unsigned long)reader.bad, (unsigned long)dropped);
}

}  // namespace console

Print &out = console::both;
