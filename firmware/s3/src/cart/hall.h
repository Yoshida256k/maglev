// 台車のアナログホールセンサー 2 個で位置を測る（型番は未定。3.3 V で動き、電圧で出るもの）
//   コースに N・S 交互に並べたマーカー磁石を読む。2 個を 1 波（N から次の N まで）の 1/4 ずらして置くと、cos・sin になる。
//   分かるのは波の中の位置だけなので、最初に「今ここにいる」と教える（PLACE）
//   円のコースで IMU を使うと（imu.h）、マーカーを短い間読めなくても、位置を失わずに続ける
#pragma once
#include <protocol.h>

namespace hall {

constexpr int PIN_A = 1, PIN_B = 2;  // GPIO（ADC1）。仮

void begin();                             // 保存した校正を読む
bool on();                                // ホールセンサーの位置を地上へ送る
bool ready();                             // 使っていて、今の位置が分かっている
void step();                              // 1 ms ごとに呼ぶ
void fill(proto::Telemetry &t);           // 位置・速度・印を入れる
float simError();                         // 模擬走行のとき：計算した位置と、模擬の本当の位置の差 [mm]。位置がなければ NAN
bool place(double mm);                    // 今の位置を教える。使っていなければ false
bool handleLine(const char *line);        // "HALL ..."

}  // namespace hall
