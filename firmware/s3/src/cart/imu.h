// 台車の IMU（MPU6050）で、台車の向きが変わる速さ（ヨー角速度）を測る
//   円のコースでは「角速度 × 半径 = 速度」になるので、マーカーを読めない間の位置を、これでつなぐ（hall.cpp）
//   直線のレールでは向きが変わらないので、位置には使わない（測って表示するだけ）
//   つながっていなくても、台車のほかの動きは変わらない
// ほかの IMU に替えるときは、imu.cpp の「MPU6050 だけの部分」を直す
#pragma once
#include <protocol.h>

namespace imu {

constexpr int PIN_SDA = 9, PIN_SCL = 8;  // GPIO（2026-12-27 に作った台車の配線に合わせた）

void begin();                      // 保存した校正を読み、読み取りを始める
bool speed(float &mm_s);           // 角速度 × 半径 [mm/s]（FWD が正）。使わない・読めていないときは false
void fill(proto::Sensors &s);      // 画面に出す、今の値を入れる
bool missing();                    // 使う設定なのに、つながっていない
bool handleLine(const char *line); // "IMU ..."

}  // namespace imu
