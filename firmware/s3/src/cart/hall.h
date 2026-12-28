// 台車のアナログホールセンサー 6 個で位置を測る（型番は未定。3.3 V で動き、電圧で出るもの。docs/decisions/009）
//   コースに等間隔で並べたマーカー磁石（全部同じ向き）を読む。6 個は、磁石の間隔（1 波）を 6 等分して並べる。
//   6 個の値から、磁石の間隔を 1 周とする cos・sin を作り、その角度を位置にする
//   分かるのは磁石と磁石の間のどこかだけなので、最初に「今ここにいる」と教える（PLACE）
//   円のコースで IMU を使うと（imu.h）、マーカーを短い間読めなくても、位置を失わずに続ける
#pragma once
#include <protocol.h>
#include "adc.h"

namespace hall {

void begin();                             // 保存した校正を読む
bool on();                                // ホールセンサーの位置を地上へ送る
bool ready();                             // 使っていて、今の位置が分かっている
void step();                              // 1 ms ごとに呼ぶ
void fill(proto::Telemetry &t);           // 位置・速度・印を入れる
void fill(proto::Sensors &s);             // 画面に出す、今の電圧・状態を入れる
void look();                              // 使っていなくても、この後しばらくは表示のために読む
uint32_t at();                            // 位置が、いつの時刻のものか [us]
float simError();                         // 模擬走行のとき：計算した位置と、模擬の本当の位置の差 [mm]。位置がなければ NAN
bool place(double mm);                    // 今の位置を教える。使っていなければ false
bool handleLine(const char *line);        // "HALL ..."

}  // namespace hall
