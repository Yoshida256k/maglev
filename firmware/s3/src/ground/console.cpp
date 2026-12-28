#include "console.h"
#include <hal/usb_serial_jtag_ll.h>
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

// 起動の途中に USB で届いた分を読み捨てる。Serial.begin() は「届いた」の印だけを消し、中身を受け口に残す。
// 残ったままだと次が入らず、USB の受信が止まり続ける（再起動の間も、アプリは 0.1 秒ごとに命令を送っている）
static void dropStaleUsb() {
  uint8_t d[64];
  noInterrupts();
  // 印があれば、割り込みがこれから読む分なので触らない。中身を先に見る（逆だと、間に届いた分を取り違える）
  if (usb_serial_jtag_ll_rxfifo_data_available() && !(usb_serial_jtag_ll_get_intraw_mask() & USB_SERIAL_JTAG_INTR_SERIAL_OUT_RECV_PKT))
    usb_serial_jtag_ll_read_rxfifo(d, sizeof(d));
  interrupts();
}

void begin() {
  dropStaleUsb();
  SemaphoreHandle_t done = xSemaphoreCreateBinary();
  xTaskCreatePinnedToCore(beginTask, "uart", 4096, done, 5, nullptr, 0);
  xSemaphoreTake(done, portMAX_DELAY);
  vSemaphoreDelete(done);
}

void poll(void (*onLine)(const char *)) {
  if (reader.read(Serial1)) onLine(reader.buf);  // 1 回に 1 行だけ（serviceSerial と同じ理由）
}

void alive() { toWire("[ground] alive", 14); }

void printStatus() {
  Serial.printf("OK UART rx=%lu bad=%lu tx_drop=%lu\n", (unsigned long)reader.good, (unsigned long)reader.bad, (unsigned long)dropped);
}

}  // namespace console

Print &out = console::both;
