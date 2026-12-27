// 基板の RGB LED に、つながりと状態を出す。色と点滅の意味は README の「LED の見方」
//   地上（Nano）：GPIO46・0・45 の 3 本。Low で点灯。3 本とも起動用のピンなので、High は出さずに「離す」だけにする
//   台車・通信用（Super Mini）：GPIO48 の WS2812。同じピンに付いている赤い LED も一緒にちらつくことがある
// 表示だけに使う。LED が消えていても、電気が来ていないとは限らない
#pragma once
#include <stdint.h>

namespace led {

enum Color : uint8_t { DARK = 0, RED = 1, GREEN = 2, YELLOW = 3, BLUE = 4, PURPLE = 5, CYAN = 6, WHITE = 7 };  // ビット 0・1・2 = 赤・緑・青
enum Blink : uint8_t { STEADY, SLOW, FAST };  // 点灯、1 秒に 1 回、1 秒に 5 回

void begin();                            // 白を点ける（起動中）
void show(Color c, Blink b = STEADY);    // loop() から呼び続ける。変わったときだけ LED に書く
bool handleLine(const char *line);       // "LED"（今の表示を答える）・"LED TEST"（赤・緑・青を 1 秒ずつ点ける）

}  // namespace led
