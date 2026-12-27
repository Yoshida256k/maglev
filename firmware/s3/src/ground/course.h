// コースの形：円（COURSE = 0）か、直線のレール（COURSE = 1）。位置は台車の先頭（FWD 側の端）[mm]
//   直線では、0 mm = コイルの列の始まり。台車は [x − L_CART_MM, x] にいる
#pragma once
#include <math.h>
#include "params.h"

namespace course {

inline bool straight() { return prm::COURSE == 1; }
inline float sectionLen() { return prm::L_TRACK_MM / lroundf(prm::N_SEC); }  // 区間の長さは、どちらの形でも同じ
// コースにある区間の数（最後の、短い区間も数える）
inline int sectionCount() { return straight() ? (int)ceilf(prm::L_RAIL_MM / sectionLen()) : (int)lroundf(prm::N_SEC); }
// 先頭が動いてよい範囲（直線）。センサーなしでは、引き寄せる先が最大 TAU_MM ずれるので、その分せまくする
inline float lo(bool open = false) { return prm::L_CART_MM + prm::END_MM + (open ? prm::TAU_MM : 0); }
inline float hi(bool open = false) { return prm::L_RAIL_MM - prm::END_MM - (open ? prm::TAU_MM : 0); }

}  // namespace course
