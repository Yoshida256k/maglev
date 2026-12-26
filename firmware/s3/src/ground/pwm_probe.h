// 自己検証：U・V・W の出力ピンをチップ内部で読み戻し、周波数・振幅・位相・3 相のそろい方を測る。
// ピンの先（配線・ゲートドライバー）は見えない。波形そのものはオシロで確かめる。
#pragma once
#include <stdint.h>

namespace probe {

bool start(double fHz);  // コア 0 で約 0.1 秒測り、続けて計算する。測定中なら false
void poll();             // 終わっていたら結果を 1 行で表示する。loop() から呼ぶ（計算はここではしない）

}  // namespace probe
