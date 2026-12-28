#include "board_info.h"
#include "status_led.h"
#include "fw_version.h"
#include <WiFi.h>
#include <esp_mac.h>
#include <esp_wifi.h>
#include <hal/usb_serial_jtag_ll.h>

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

void beginUsb() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // モニターを開いていなくても止まらないように
  dropStaleUsb();
}

void printBoardInfo() {
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  Serial.printf("[%s] chip=%s rev=%d cores=%d cpu=%luMHz\n", ROLE_NAME, ESP.getChipModel(),
                ESP.getChipRevision(), ESP.getChipCores(), (unsigned long)ESP.getCpuFreqMHz());
  Serial.printf("[%s] version=%s\n", ROLE_NAME, version());
  Serial.printf("[%s] mac=%02X:%02X:%02X:%02X:%02X:%02X flash=%luMB psram=%luKB heap_free=%luKB\n",
                ROLE_NAME, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5],
                (unsigned long)(ESP.getFlashChipSize() >> 20), (unsigned long)(ESP.getPsramSize() >> 10),
                (unsigned long)(ESP.getFreeHeap() >> 10));
}

const char *version() { return FW_VERSION; }

bool handleCommonCommand(const char *line) {
  int ch;
  if (sscanf(line, "ch %d", &ch) == 1) {
    esp_err_t e = (ch >= 1 && ch <= 13) ? esp_wifi_set_channel((uint8_t)ch, WIFI_SECOND_CHAN_NONE)
                                        : ESP_ERR_INVALID_ARG;
    Serial.printf("[%s] channel=%d %s\n", ROLE_NAME, ch, esp_err_to_name(e));
    return true;
  }
  if (strcmp(line, "ID") == 0) {  // 操作アプリが、つないだボードを見分けるのに使う
    Serial.printf("OK ID MAGLEV-%s\n", ROLE_NAME);
    return true;
  }
  if (led::handleLine(line)) return true;
  if (strcmp(line, "reboot") == 0) {
    Serial.printf("[%s] rebooting\n", ROLE_NAME);
    delay(50);
    ESP.restart();
  }
  return false;
}

// 1 回に 1 行だけ処理して戻る。続けて届くと loop() が進まず、地上では「動いている」合図が切れて FAULT LOOP で止まるため
void serviceSerial(bool (*onLine)(const char *line)) {
  static char buf[128];
  static size_t n = 0;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      buf[n] = 0;
      if (!onLine(buf)) Serial.printf("echo: %s\n", buf);
      n = 0;
      return;
    } else if (n < sizeof(buf) - 1) {
      buf[n++] = c;
    }
  }
}

void printHeartbeat() {
  Serial.printf("[%s] alive t=%lus heap_free=%luKB psram_free=%luKB\n", ROLE_NAME,
                (unsigned long)(millis() / 1000), (unsigned long)(ESP.getFreeHeap() >> 10),
                (unsigned long)(ESP.getFreePsram() >> 10));
}
