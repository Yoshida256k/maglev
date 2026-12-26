// 台車の走行の模擬（試験用）：地上から届いた出力（SIM_DRIVE）で、台車が動いたことにして位置と速度を計算する。
// 本物の磁石・コイルの値ではない。制御のつながりと安全の動きを、S3 2 台だけで確かめるためのもの。
#pragma once
#include <protocol.h>

namespace sim {

bool on();
void onDrive(const proto::SimDrive &d);  // 受信コールバックから
void step();                             // 1 ms ごとに呼ぶ
void fill(proto::Telemetry &t);          // 位置・速度・印を入れる
bool muted();                            // 送信を止めている（無線が切れたときの試験）
bool handleLine(const char *line);       // "SIM ..."

}  // namespace sim
