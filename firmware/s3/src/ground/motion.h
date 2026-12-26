// 位置に合わせた運転の計算（ハードには触らない）：速度の PI 制御、位置決め、振幅の範囲、動かないことの検出
#pragma once
#include <stdint.h>

namespace motion {

enum Mode : uint8_t { SPEED, GOTO, STOPPING };
enum Result : uint8_t { RUNNING, STOPPED, ARRIVED, HOLD_END, STALL, WRONG_WAY, OVERSPEED };

void start(double v);              // 今の速度から始める
void setSpeed(double v);           // 目標の速度 [m/s]（符号つき）
void setTarget(double x);          // 目標の位置 [mm]（周回数を含む）
void stop();                       // ACC_MAX で減速して止まる
Mode mode();

// 1 回分の計算。x [mm]・v [m/s] から、振幅 m（符号つき。負は逆向きの推力）を決める
Result step(double dt, double x, double v, double &m);

double vRef();
double target();
double electricalDeg(double x, double v);  // 出力する電気角 [°]
double freq(double v);                     // 電気角の周波数 [Hz]（符号つき）
// V/f 制限（要求仕様_ファーム 3.3）：コイルのインピーダンスから、周波数 f で流してよい振幅。逆起電力は入れない
double zLimit(double f);
// 振幅の範囲：電流 |V − E| / |Z| が上限を超えない範囲。E = KE × v
void limits(double v, double &lo, double &hi);

}  // namespace motion
