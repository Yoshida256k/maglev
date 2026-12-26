// 試験用のインバーター操作（INV コマンド）。RP2040 版の INV のうち、3 相の正弦波だけ
#pragma once

namespace inv {

void begin();                      // pwm3 を用意する。setup() から（コア 1）
void poll();                       // loop() から呼び続ける
bool handleLine(const char *line);  // "INV ..." なら処理して true

}  // namespace inv
