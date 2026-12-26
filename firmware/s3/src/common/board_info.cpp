#include "board_info.h"
#include <WiFi.h>
#include <esp_mac.h>

void printBoardInfo() {
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  Serial.printf("[%s] chip=%s rev=%d cores=%d cpu=%luMHz\n", ROLE_NAME, ESP.getChipModel(),
                ESP.getChipRevision(), ESP.getChipCores(), (unsigned long)ESP.getCpuFreqMHz());
  Serial.printf("[%s] mac=%02X:%02X:%02X:%02X:%02X:%02X flash=%luMB psram=%luKB heap_free=%luKB\n",
                ROLE_NAME, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5],
                (unsigned long)(ESP.getFlashChipSize() >> 20), (unsigned long)(ESP.getPsramSize() >> 10),
                (unsigned long)(ESP.getFreeHeap() >> 10));
}

void serviceSerialEcho() {
  static char buf[128];
  static size_t n = 0;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      buf[n] = 0;
      Serial.printf("echo: %s\n", buf);
      n = 0;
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
