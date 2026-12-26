// 地上（ground）と台車（cart）が ESP-NOW で交わすデータの形。両方のファームウェアがこの 1 つを使う。
// 形を変えたら VERSION を上げる。受け手は VERSION が違うパケットを捨てる。
#pragma once
#include <stdint.h>
#include <esp_now.h>

namespace proto {

constexpr uint8_t VERSION = 1;

enum Type : uint8_t {
  HELLO = 1,      // 地上 → 全体（ブロードキャスト）：相手を探す
  HELLO_ACK = 2,  // 台車 → 地上：見つけた
  PING = 3,       // 地上 → 台車：往復時間の測定
  PONG = 4,       // 台車 → 地上：PING をそのまま返す
};

struct __attribute__((packed)) Header {
  uint8_t version;
  uint8_t type;
};

struct __attribute__((packed)) Ping {  // PING / PONG 共通
  Header h;
  uint32_t seq;        // 通し番号
  uint32_t t_send_us;  // 地上が送った時刻（地上の micros()）
};

// 相手（ユニキャスト）への送信の速さ。ESP-NOW の標準は 1 Mbps（802.11b）で、1 kHz の往復には遅すぎる。
// 2 台とも同じ値にする。距離が足りなくなったら下げる（WIFI_PHY_RATE_6M など）
constexpr wifi_phy_mode_t PHY_MODE = WIFI_PHY_MODE_11G;
constexpr wifi_phy_rate_t PHY_RATE = WIFI_PHY_RATE_24M;

inline esp_err_t setPeerRate(const uint8_t *mac) {
  esp_now_rate_config_t rc = {};
  rc.phymode = PHY_MODE;
  rc.rate = PHY_RATE;
  return esp_now_set_peer_rate_config(mac, &rc);
}

inline bool valid(const uint8_t *data, int len, Type type, int size) {
  if (len < (int)sizeof(Header) || len != size) return false;
  const Header *h = reinterpret_cast<const Header *>(data);
  return h->version == VERSION && h->type == type;
}

}  // namespace proto
