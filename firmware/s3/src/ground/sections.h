// コイルを飛ばすリレー（docs/decisions/013）。円のコースのコイルは、相ごとに全部直列。1 周を N_SEC 個のまとまりに分け、
// 台車のいないまとまりを、コイルと並列に入れたリレーで飛ばす。ビット 0 = まとまり 1
//   リレー ON（High）= 飛ばす、OFF（Low・電源なし・つながない）= 使う。同じまとまりの U・V・W は、1 本の信号で一緒に動く
//   全部を飛ばすと、U・V・W が中性点で直接つながって短絡する。いつも USE 個以上を使う
#pragma once
#include <stdint.h>

namespace sections {

// 仮の割り当て（基板の表示 A0 A1 A3 A4 A5）。ULN2803 につなぐ。GPIO3（起動用）は避けた
constexpr int PINS[] = {1, 2, 4, 11, 12};
constexpr int MAX_SEC = sizeof(PINS) / sizeof(PINS[0]);
constexpr int USE = 2;    // 走っている間に使うまとまりの数。台車は短いので、隣り合う 2 つに必ず収まる

void begin();             // 全部 OFF（全部使う）
bool set(uint16_t skip);  // 飛ばすまとまり。USE 個を使えなくなる指示は、受けずに false
uint16_t skipped();       // 飛ばすように指示しているまとまり
uint16_t sure();          // 確実に使っているまとまり（OFF にしてから T_RELAY_OFF_MAX たったもの）
int used();               // その数。直列なので、抵抗とインダクタンスはこの数だけ足し合わせる
uint16_t guess();         // 今、電流が通っていそうなまとまり（模擬走行に伝える。リレーは最大の半分の時間で動くとみなす）
void forget();            // 次に wanted() を呼んだとき、使うまとまりを選び直す
uint16_t wanted(float x, float v);  // 台車の位置 [mm]・速度 [m/s] から、飛ばすべきまとまり
void toward(uint16_t want);         // 電流を流したまま、そこへ近づける。1 ms ごとに呼ぶ。先に「使う」に戻し、確実になってから飛ばす
bool late(float x);       // 台車の下に、確実に使っているとは言えないまとまりがある（先読みが足りない）
float vMax();             // 先読みが間に合う速度 [m/s]。リレーを使えない設定なら 0

}  // namespace sections
