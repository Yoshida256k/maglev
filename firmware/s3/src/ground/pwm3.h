// 地上の 3 相 PWM のうち、ハードに触る部分（MCPWM・SD・非常停止・即時停止）
//
// ゲートドライバーは IR2302：IN=High で上アーム ON、IN=Low で下アーム ON。デッドタイムはドライバーが作る。
// SD は負論理で 3 個共通。Low で全アーム OFF。
#pragma once
#include <stdint.h>

namespace pwm3 {

// ---- ピン（変えるのはここだけ） ----
constexpr int PIN_U = 5;      // D2
constexpr int PIN_V = 6;      // D3
constexpr int PIN_W = 7;      // D4
constexpr int PIN_SD = 8;     // D5。外付け 10 kΩ で GND へ（リセット中・書き込み中も Low にするため）
constexpr int PIN_ESTOP = 9;  // D6。押すと GND
constexpr int PIN_OC = 10;    // D7。過電流コンパレーター（オープンコレクター。過電流で Low）

constexpr uint32_t TIMER_HZ = 160000000;
constexpr uint32_t CARRIER_HZ = 20000;
constexpr uint32_t PEAK = TIMER_HZ / CARRIER_HZ / 2;  // 三角波の山 = duty 100 % の比較値（4000）
constexpr uint32_t CC_MIN = PEAK * 2 / 100;           // duty 2 %（1 周期ごとに必ず下アームを ON にする）
constexpr uint32_t CC_MAX = PEAK - CC_MIN;

enum Trip : uint8_t { TRIP_NONE, TRIP_ESTOP, TRIP_LOOP, TRIP_OC };  // 割り込みが出力を止めた理由

struct IsrStats {
  uint32_t count, missed;      // 割り込みの回数、抜けた回数
  uint32_t execAvg, execMax;   // 処理時間 [CPU サイクル]
  uint32_t periodMax;          // 割り込みの間隔の最大 [CPU サイクル]
};

void safePins();       // setup() の最初に呼ぶ：SD = Low、全 IN = Low
bool begin();          // PWM と割り込みを用意する（出力は止めたまま）。呼んだコアで割り込みが動く
bool enableLow();      // 全 IN = Low のまま SD = High（ブートストラップの充電）。非常停止中なら false
bool startSine();      // 固定を外して正弦波を出し始める（m = 0 なら全脚 50 %）
void hardStop();       // 即時停止：SD = Low が先、その後 IN = Low。割り込みからも呼べる
void setWave(int32_t step, int32_t mQ15);  // 1 キャリアごとの電気角の増分（2^32 = 360°）と振幅。負の増分は逆回り
void setTheta(uint32_t th);                 // 電気角を直接決める（U 相 = m sin θ）
void setVector(uint32_t th, int32_t step, int32_t mQ15);  // 角度・増分・振幅を同時に決める
uint32_t theta();
enum Beat : uint8_t { BEAT_LOOP, BEAT_CONTROL, BEATS };
void kick(Beat who);   // loop() と制御のタスクが、それぞれ呼び続ける。どちらかが 100 ms 途切れると割り込みが止める

Trip trip();           // 割り込みが止めた理由。clearTrip() まで保持
void clearTrip();
uint32_t tripCycle();  // SD を Low にした直後の CPU サイクル（非常停止の速さの確認用）
bool sdHigh();         // SD ピンの実際のレベル
bool sdHeldLow();      // High にしているのに Low：外の保護回路が引いている
void dropSd();         // 線だけを Low にする。sdHeldLow() の確認用（INV TEST SDLOW）
bool ocActive();       // 過電流の信号が出ている
bool estopPressed();
IsrStats takeStats();  // 前回呼んでからの値

void loadLastCrash();   // リセットをまたいだ記録を読み出して消す。setup() で 1 回
void printLastCrash();  // 前回のリセット前に、異常で止めたかどうかを表示する

}  // namespace pwm3
