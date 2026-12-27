// ホールセンサー 6 個の電圧。ADC に自動で順番に読ませ続け（連続変換、DMA）、0.5 ms ごとに平均を取る
//   1 個ずつ analogRead() で読むと、6 個で 1 ms を超えてしまう。これなら待ち時間がなく、雑音も平均で減る
//   ADC2（GPIO11〜20）は無線と取り合いになるので、6 個とも ADC1（GPIO1〜10）につなぐ
#pragma once
#include <stdint.h>

namespace adc {

constexpr int N = 6;
constexpr int PINS[N] = {1, 2, 4, 5, 6, 7};  // GPIO。3 は起動用、8・9 は IMU なので飛ばす【仮】

// 動かすのは、センサーを使う間だけ。無線の準備（WiFi.mode）の間に動いていると、その後ずっと無線の送信が遅れ、
// 2 台の時刻がずれて電流が増える（実機。docs/decisions/009）。無線の準備の後に始めれば起きない
bool begin();           // 準備だけ。まだ始めない
void run(bool want);    // 始める・止める。始めたタスクしか止められないので、1 ms ごとの処理からだけ呼ぶ
void hold(bool on);     // 無線を入れ直す間、止めておく
bool read(float *mv, uint32_t &us);  // いちばん新しい平均 [mV] と、その 0.5 ms の真ん中の時刻。まだなければ false

}  // namespace adc
