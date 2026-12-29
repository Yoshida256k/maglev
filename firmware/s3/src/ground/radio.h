// 台車との無線（ESP-NOW）。受信はコア 0、ほかはコア 1（loop）で動く
#pragma once
#include <stdint.h>
#include <protocol.h>

namespace radio {

struct Cart {
  bool valid;      // 台車が位置を決められている
  bool sim;        // 模擬走行の値
  uint32_t ageUs;  // 最後の値の古さ。一度も受けていない・時計が合っていないときは最大値
  uint32_t jumps;  // 位置が飛んだ回数（増えたら異常）
  double x;        // 今の位置の予測 [mm]。周回数 × 1 周の長さ ＋ 1 周の中の位置
  float v;         // 速度 [m/s]（FWD が正）
};

void begin();
void poll();         // loop() から呼び続ける
void printSecond();  // この 1 秒の受信の集計を表示する
bool handleLine(const char *line);  // "reset"（集計を 0 に）・"stats"（集計を表示）
// 無線のチャンネルを決め直し、台車も連れていく。0：すいているものを選ぶ（約 0.8 秒）。1・6・11：それにする。
// その間は台車とつながらないので、止まっているときだけ呼ぶ。台車へ命令を送っている途中なら false
bool tune(int ch);
bool usable(double ch);              // tune() に渡せる値か
void printChannel();                // 今のチャンネルと、選んだときに測った値（INV CHANNEL）
Cart cart();
struct Link {     // 電波の様子。画面に出すだけで、制御には使わない
  float rssi;     // 台車から届いた電波の強さの平均 [dBm]。前に読んでから何も届いていなければ 0
  float gapMs;    // 台車の値が届いた間隔の最大 [ms]。一度も受けていなければ 99999
};
Link takeLink();  // 前に読んでからの集計を返し、0 に戻す
bool sendText(const char *s);  // 台車へコマンドを送る。届くまで 1 秒間送り直す。返事は "CART ..." と表示する。つながっていなければ false
const char *textProblem();     // "BUSY"：まだ届いていないコマンドがある  "PLACE"：最後の「置いた位置」が届かなかった  nullptr：なし
void printSensors();           // 台車のセンサーの今の値を表示する（INV SENS）
uint32_t sensorsCount();                         // センサーの値を受けた回数。記録で、新しい値が来たかを見る
void sensors(proto::Sensors &s);                // 最後の値
float sensorsAgeMs();          // その値の古さ。一度も受けていなければ 99999
// 模擬走行の台車へ、今の出力を伝える（試験用）
bool sendSim(uint32_t theta, float fHz, float m, bool on, uint16_t sections, float vdc);

}  // namespace radio
