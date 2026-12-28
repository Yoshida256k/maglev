// 台車の走行の模擬（試験用）：地上から届いた出力（SIM_DRIVE）で、台車が動いたことにして位置と速度を計算する。
// 本物の磁石・コイルの値ではない。制御のつながりと安全の動きを、S3 2 台だけで確かめるためのもの。
#pragma once
#include <protocol.h>

namespace sim {

bool on();
bool hallOn();                           // 模擬した台車の位置を、模擬のホールセンサー（hall.cpp）で読む
void hallVolts(float wave, float *v);    // そのときの 6 個の電圧 [mV]
bool imuOn();                            // 模擬の IMU を使う（imu.cpp）
bool imuSpeed(float &mm_s);              // 模擬の IMU から求めた速度 [mm/s]。0 点のずれ・目盛りのずれ・雑音つき
double trueMm();                         // 模擬の本当の位置 [mm]（周回数を含む）
uint32_t at();                           // それが、いつの時刻のものか [us]
void checkHall();                        // ホールで計算した位置との差を集計する。hall::step() の後に呼ぶ
void place(double mm);                   // 台車をその位置に置く
void onDrive(const proto::SimDrive &d);  // 受信コールバックから
void step();                             // 1 ms ごとに呼ぶ
void fill(proto::Telemetry &t);          // 位置・速度・印を入れる
bool muted();                            // 送信を止めている（無線が切れたときの試験）
bool handleLine(const char *line);       // "SIM ..."

}  // namespace sim
