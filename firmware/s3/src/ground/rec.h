// 運転の記録：出力が入っている間と、切れた後の 1 秒を、1 ms ごとに PSRAM へ残す（約 200 秒分。古い順に消える）
//   異常で止まったときも、直前までが残る。電源を切るか再起動すると消える
//   読み出しは INV REC。形を変えたら、app/web/js/drive/record.js も直す
#pragma once
#include <stdint.h>

namespace rec {

struct __attribute__((packed)) Fast {  // 1 ms ごと
  uint32_t t_us;      // 地上の micros()
  float x;            // 台車の位置 [mm]（測った値から今の時刻まで進めたもの。円では周回数も入る）。flags の VALID がないときは意味がない
  float aux;          // MOVE：磁界の位置 [mm]　GOTO：目標の位置 [mm]　ほか：0
  int16_t v;          // 台車の速度 [mm/s]
  int16_t vref;       // 目標の速度 [mm/s]（MOVE では磁界の速度）
  int16_t m;          // 振幅 × 32768（符号つき。負は逆向きの推力）
  int16_t mlim;       // 振幅の上限 × 32768
  int16_t f;          // 電気角の周波数 [0.1 Hz]
  uint16_t theta;     // 出力の電気角。65536 = 360°
  uint16_t age;       // 台車の値の古さ [10 µs]
  uint16_t ctrl;      // 1 つ前の回の、制御の計算時間 [µs]
  uint16_t relay;     // リレーで飛ばしているまとまり（ビット 0 = まとまり 1）
  uint8_t state;      // 状態の番号（INV REC の states の順）
  uint8_t flags;      // Flags
};
static_assert(sizeof(Fast) == 32, "app/web/js/drive/record.js と合わせる");

enum Flags : uint8_t { VALID = 1, SIM = 2, SD = 4, REV = 8, SYNCED = 16 };

struct __attribute__((packed)) Slow {  // 台車のセンサーの値。0.1 秒ごと
  uint32_t t_us;
  uint16_t hall[6];   // [mV]
  uint16_t amp;       // × 1000
  int16_t acc[3];     // [1/1000 g]
  float rate;         // [°/s]
  int16_t temp;       // [0.1 ℃]
  uint16_t flags;     // proto::SensorFlags
};
static_assert(sizeof(Slow) == 32, "app/web/js/drive/record.js と合わせる");

void begin();
bool recording(bool on);               // 今の 1 ms を残すか。on：出力が入っている。制御のタスクから 1 ms ごとに呼ぶ
void add(const Fast &f);
void add(const Slow &s);
void fault(const char *why);           // この運転が止まった理由
void command(const char *args, bool wire, const char *const *states, int nStates);  // "INV REC ..."

}  // namespace rec
