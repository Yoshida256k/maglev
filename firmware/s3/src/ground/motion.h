// 位置に合わせた運転の計算（ハードには触らない）：速度の PI 制御、位置決め、振幅の範囲、動かないことの検出
#pragma once
#include <stdint.h>

namespace motion {

enum Mode : uint8_t { SPEED, GOTO, STOPPING };
enum Result : uint8_t { RUNNING, STOPPED, ARRIVED, HOLD_END, STALL, WRONG_WAY, OVERSPEED, RAIL_END, OFF_RAIL };

void start(float v);              // 今の速度から始める
void setSpeed(float v);           // 目標の速度 [m/s]（符号つき）
void setTarget(double x);          // 目標の位置 [mm]（周回数を含む）
void stop();                       // ACC_MAX で減速して止まる
Mode mode();

// 1 回分の計算。x [mm]・v [m/s] から、振幅 m（符号つき。負は逆向きの推力）を決める
Result step(float dt, double x, float v, float &m);

float vRef();
double target();
float electricalDeg(double x, float v);  // 出力する電気角 [°]
float freq(float v);                     // 電気角の周波数 [Hz]（符号つき）
// V/f 制限（docs/運転と保護.md）：コイルのインピーダンスと V_DROP から、周波数 f で流してよい振幅。逆起電力は入れない
float zLimit(float f);
// 振幅の範囲：電流 |V − E| / |Z| が上限を超えない範囲。E = KE × v
void limits(float v, float &lo, float &hi);

}  // namespace motion
