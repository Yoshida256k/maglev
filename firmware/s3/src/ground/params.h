// 運転のパラメータ（要求仕様_ファーム 3.12）。INV SET / GET / SAVE / DEFAULTS で読み書きする。
// 単位は名前の右のとおり。範囲の外は受け付けない。【要確定】の値も、ここで変えれば再ビルドはいらない。
#pragma once

//    名前             既定    最小    最大    単位
#define PARAM_LIST(X)                                                                                 \
  X(VDC,             24,     5,      30,     "V")      /* 母線電圧。実際より小さくすると電流制限が甘くなる */ \
  X(R_COIL,          0.48,   0.01,   100,    "ohm")    /* 1 区間・1 相（2 個直列）。実測値に置き換える */     \
  X(L_COIL,          0.38,   0.001,  100,    "mH")     /* 同上 */                                          \
  X(I_COIL_MAX,      2.5,    0.05,   10,     "A")      /* 1 区間あたりのピーク */                           \
  X(I_INV_MAX,       10,     0.05,   30,     "A")      /* インバーターのピーク【要確定】 */                  \
  X(N_ON_MAX,        3,      1,      10,     "-")      /* 同時に ON にする区間の数 */                       \
  X(M_ABS,           M_CEIL, 0,      M_CEIL, "-")      /* 振幅の上限 */                                    \
  X(RAMP_F_HZ_PER_S, 50,     0.1,    100000, "Hz/s")   /* 【調整】 */                                      \
  X(RAMP_M_PER_S,    0.5,    0.01,   10,     "1/s")    /* 【調整】。止めるときは使わず、いつも 2.0 /s */

namespace prm {

// 振幅の絶対上限。SD の確認（README の「確かめ方 2」）に合格するまで 0.3 のままにする。要求仕様では 0.8
constexpr double M_CEIL = 0.3;

#define X(name, def, lo, hi, unit) extern double name;
PARAM_LIST(X)
#undef X

void load();                              // フラッシュから読む。setup() で 1 回
bool set(const char *name, double value);  // 名前がない・範囲の外なら false（理由は表示する）
bool print(const char *name);             // nullptr なら全部
void defaults();                          // 既定値に戻す（フラッシュはそのまま）
bool save();                              // フラッシュに書く。その間 PWM の割り込みが止まるので、SD = Low のときだけ呼ぶ

}  // namespace prm
