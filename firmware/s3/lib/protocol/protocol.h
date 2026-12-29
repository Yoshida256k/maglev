// 地上（ground）と台車（cart）が ESP-NOW で交わすデータの形。両方のファームウェアがこの 1 つを使う。
// 形を変えたら VERSION を上げる。受け手は VERSION が違うパケットを捨てる。
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <esp_now.h>

namespace proto {

constexpr uint8_t VERSION = 8;

enum Type : uint8_t {
  HELLO = 1,      // 地上 → 全体（ブロードキャスト）：相手を探す
  HELLO_ACK = 2,  // 台車 → 地上：見つけた
  PING = 3,       // 地上 → 台車：時計合わせ
  PONG = 4,       // 台車 → 地上：PING に台車の時刻を足して返す
  TELEMETRY = 5,  // 台車 → 地上：位置・速度・測った時刻（1 kHz）
  SIM_DRIVE = 6,  // 地上 → 台車：今の出力。台車が走行を模擬するときだけ使う（試験用）
  TEXT = 7,       // 地上 → 台車：コマンド（HALL・SIM・PLACE）。台車 → 地上：その返事
  SENSORS = 8,    // 台車 → 地上：センサーの今の値（10 回/秒）。画面に出すだけで、制御には使わない
  TUNE = 9,       // 地上 → 台車（ブロードキャスト）：チャンネルを選んでいるので静かに。決まったら、移る先
};

// 使うチャンネル。地上はこの中から選び、台車は地上が見つからないときにこの順で探す
constexpr uint8_t CHANNELS[] = {1, 6, 11};
constexpr int CHANNEL_N = sizeof(CHANNELS);

struct __attribute__((packed)) Header {
  uint8_t version;
  uint8_t type;
};

struct __attribute__((packed)) Ping {  // PING / PONG 共通
  Header h;
  uint32_t seq;        // 通し番号
  uint32_t t_send_us;  // 地上が送った時刻（地上の micros()）
  uint32_t t_cart_us;  // 台車が受けた時刻（台車の micros()）。PING では 0
  uint8_t look;        // PING：アプリがセンサーの値を見ている（1 の間、台車は使っていないホールセンサーも読む）
};

enum TelemetryFlags : uint8_t {
  POS_VALID = 1,  // 位置が決まっている。立っていないとき、地上は運転しない
  SIMULATED = 2,  // 模擬走行の値。地上は INV SIM 1 のときだけ受け付ける
};

struct __attribute__((packed)) Telemetry {
  Header h;
  uint32_t seq;      // 送った分だけ増える通し番号。抜け = 取りこぼし
  uint32_t t_us;     // 測った時刻（台車の micros()）
  int32_t pos_um;    // 台車の先頭の位置 [µm]。0 以上、1 周の長さ未満
  int16_t lap;       // 周回数（FWD で増える）
  int32_t vel_mm_s;  // 速度 [mm/s]（FWD が正）
  uint8_t flags;     // TelemetryFlags
};

enum SensorFlags : uint16_t {
  HALL_ON = 1,        // 位置に使っている
  HALL_CAL = 2,       // 校正済み
  HALL_BUSY = 4,      // 校正中
  HALL_READ = 8,      // 電圧を読めている（つながっていなくても、浮いた電圧が読める）
  HALL_SIM = 16,      // 模擬のセンサーの値
  IMU_FOUND = 32,     // つながっている
  IMU_ON = 64,        // 位置に使っている
  IMU_CAL = 128,      // 校正済み
  IMU_CLIP = 256,     // 直前の 1 秒に、測れる範囲を超えた
};

struct __attribute__((packed)) Sensors {
  Header h;
  uint16_t flags;        // SensorFlags
  uint16_t hall_mv[6];   // ホールセンサーの電圧 [mV]
  uint16_t hall_amp;     // 6 個を合わせた強さ × 1000（1000 が校正のとき）
  float rate;            // 向きが変わる速さ [°/s]。左回りが正
  float yaw;             // 向き [°]。起動か IMU ZERO からの合計
  int16_t acc_mg[3];     // 加速度 [1/1000 g]。センサーの X・Y・Z
  int16_t temp_10;       // IMU の温度 [0.1 ℃]
  uint16_t imu_errors;   // IMU の読み取りに失敗した回数
  int16_t chip_10;       // 台車のマイコンのチップの温度 [0.1 ℃]。まだ測っていなければ 0
};

struct __attribute__((packed)) SimDrive {
  Header h;
  uint32_t t_us;       // theta の時刻（台車の micros() に直した値）
  uint32_t theta;      // 電気角（2^32 = 360°）
  int32_t step_mhz;    // 電気角の周波数 [mHz]。負は逆回り
  int16_t m_q15;       // 振幅（符号つき）
  uint8_t on;          // SD = High で出力中
  uint16_t sections;   // 電流が通るまとまり（ビット 0 = まとまり 1）。ほかは、リレーで飛ばしている
  uint16_t vdc_10mv;   // 母線電圧
};

struct __attribute__((packed)) Tune {
  Header h;
  uint8_t ch;         // 移る先のチャンネル。0：まだ選んでいる
  uint16_t quiet_ms;  // 台車が何も送らないでいる時間
};

struct __attribute__((packed)) Text {  // 使った長さだけ送る（textSize）。送り直しは text.h
  Header h;
  uint32_t id;  // 1 つごとに変わる番号。送り直しても同じ
  char s[220];  // 0 で終わる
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

inline size_t textSize(const Text &t) { return offsetof(Text, s) + strlen(t.s) + 1; }

inline bool getText(const uint8_t *data, int len, Text &t) {
  if (len <= (int)offsetof(Text, s) || len > (int)sizeof(Text) || !valid(data, len, TEXT, len) || data[len - 1]) return false;
  memcpy(&t, data, len);
  return true;
}

}  // namespace proto
