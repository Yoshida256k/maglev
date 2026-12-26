// 台車のアナログホールセンサー 2 個で位置を測る（型番は未定。3.3 V で動き、電圧で出るもの）
//   コースに N・S 交互に並べたマーカー磁石を読む。2 個を 1 波（N から次の N まで）の 1/4 ずらして置くと、cos・sin になる。
//   分かるのは波の中の位置だけなので、最初に「今ここにいる」と教える（PLACE）
#pragma once
#include <protocol.h>

namespace hall {

constexpr int PIN_A = 1, PIN_B = 2;  // GPIO（ADC1）。仮

void begin();                             // 保存した校正を読む
bool on();                                // ホールセンサーの位置を地上へ送る
void step();                              // 1 ms ごとに呼ぶ
void fill(proto::Telemetry &t);           // 位置・速度・印を入れる
bool place(double mm);                    // 今の位置を教える。使っていなければ false
bool handleLine(const char *line);        // "HALL ..."

}  // namespace hall
