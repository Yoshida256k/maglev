// 3 相インバーターの運転（INV コマンド）。コマンドの一覧は inverter.cpp の先頭
#pragma once

namespace inv {

void begin();                      // pwm3 を用意する。setup() から（コア 1）
void startControl();               // 1 ms ごとの制御を始める。setup() の最後に
void service();                    // loop() から呼び続ける（表示など）
void bridgeChip(float c);  // 通信用のマイコンのチップの温度 [℃]。線で届いたとき
bool handleLine(const char *line, bool wire = false);  // "INV ..." なら処理して true。wire：通信用の S3 への線から届いた

}  // namespace inv
