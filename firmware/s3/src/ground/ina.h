// 母線の電流・電圧・電力（INA226。docs/decisions/014）。画面に出すだけで、制御にも保護にも使わない。付いていなくても動く
//   シャントは設定で選ぶ：SHUNT_A（外付け。○ A / 75 mV の ○。0 = なし）、R_INA（モジュールに付いている抵抗）、I_BUS_CAL（実際の電流に合わせる係数）
#pragma once

namespace ina {

constexpr int PIN_SDA = 13, PIN_SCL = 14;  // 基板の表示 A6・A7【仮】

struct Bus {
  bool ok;     // つながっていて、値が新しい
  float i;     // 母線の電流の平均 [A]。インバーターへ流れる向きが正
  float iMax;  // 大きさが最大だったときの電流 [A]
  float v;     // 母線の電圧の平均 [V]
  float p;     // 電力の平均 [W]
};

void begin();                    // 読み取りのタスクを始める（コア 0）
Bus take();                      // 前に読んでからの集計。新しい値がなければ、最後の値
void test(float mv, float v);    // 試験用：3 秒間、INA226 の代わりにこの値を使う（シャントの電圧 [mV]、母線の電圧 [V]）

}  // namespace ina
