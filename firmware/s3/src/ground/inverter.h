// 3 相インバーターの運転（INV コマンド）。コマンドの一覧は inverter.cpp の先頭
#pragma once

namespace inv {

void begin();                      // pwm3 を用意する。setup() から（コア 1）
void poll();                       // loop() から呼び続ける
bool handleLine(const char *line);  // "INV ..." なら処理して true

}  // namespace inv
