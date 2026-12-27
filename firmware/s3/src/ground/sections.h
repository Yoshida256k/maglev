// 区間リレー（要求仕様_ファーム 3.7）：台車のいる区間と、これから入る区間だけを ON にする
// ビット 0 = 区間 1。リレーは U 相と V 相を開閉する。ULN2803 につなぐ（High で ON）
#pragma once
#include <stdint.h>

namespace sections {

// 仮の割り当て（基板の表示 A0 A1 A3 A4 A5 A6 A7 D8 D10 D11）。
// GPIO3（起動用）と GPIO18（起動時に High が出ることがある）は避けた
constexpr int PINS[] = {1, 2, 4, 11, 12, 13, 14, 17, 21, 38};
constexpr int MAX_SEC = sizeof(PINS) / sizeof(PINS[0]);

void begin();             // 全部 OFF
void set(uint16_t mask);
uint16_t on();            // ON を指示している区間
uint16_t closed();        // そのうち、接点が閉じるまでの時間（T_RELAY_ON_MAX）がたったもの
uint16_t wanted(float x, float v);  // 台車の位置 [mm]・速度 [m/s] から、ON にすべき区間
bool late(float x);      // 台車の下に、まだ接点が閉じていない区間がある（先読みが足りない）
int maxOn();             // 同時に電流が流れうる区間の数。リレーがなければ（RELAY = 0）、コースの全区間
float vMax();            // 同時に ON にする数が N_ON_MAX を超えない速度 [m/s]

}  // namespace sections
