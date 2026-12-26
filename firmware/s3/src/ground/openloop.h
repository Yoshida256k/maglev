// センサーなしで動かす（直線用）：台車を電気角に引き寄せ、磁界をゆっくり動かして、決めた距離だけ連れていく。
// 台車がついてきたかは分からない。位置は「連れていったはずの位置」（推定）
#pragma once

namespace openloop {

enum Result { RUNNING, DONE };

void place(float x);         // 台車を置いた位置 [mm]
void forget();                // 位置が分からなくなった
bool known();
float x();                   // 推定の位置 [mm]
float v();                   // 磁界の速度 [m/s]
int legs();                   // 残りの片道の数
void start(float target, float vmax, int legs);  // 片道を legs 回（2 以上なら、元の位置との間を往復）
void stop();                  // 減速して止まる
bool pulling();               // 引き寄せている間（まだ動かさない）
Result step(float dt, bool atFull);  // atFull：振幅が指令まで上がった

}  // namespace openloop
