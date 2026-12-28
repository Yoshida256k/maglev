"""試験用レールの干渉とすき間の確認。台車を真ん中と両端、浮く高さの下限・上限、左右の壁に寄せた位置で調べる（約 1 分）

    python check_clearance.py            # 角形の駆動磁石の台車
    python check_clearance.py --disc 2   # 丸磁石だけのテスト用の台車（推進用は 2 枚重ね。3 も）
"""
import argparse
import sys
import cadquery as cq
import test_rail_model as m
from clearance import dist, parts_of, report

sys.stdout.reconfigure(encoding="utf-8")
bad = 0
ap = argparse.ArgumentParser()
ap.add_argument("--disc", type=int, choices=(0, 2, 3), default=0)
DISC = ap.parse_args().disc

print("== 組み立て全体（台車は中央・高さ 3.5 mm）")
fixed = cq.Assembly(name="fixed")
m.add_fixed(fixed)
F = parts_of(fixed)


def cart(x, z, y=0.0, electronics=False):
    a = cq.Assembly(name="cart")
    m.add_cart(a, x, z, y, electronics, True, DISC)
    return parts_of(a)


bad += report({**F, **cart(m.LEN / 2, m.FLY, 0, True)})
C = cart(m.LEN / 2, m.FLY)
near = lambda a, b: min((dist({"a": u, "b": v}, "a", "b"), i, j) for i, u in C.items() if i.startswith(a) for j, v in F.items() if j.startswith(b))
gaps = {"駆動磁石 → 巻線": near("magnet", "winding"), "浮上磁石 → 床の磁石": near("lev", "floor"), "ローラー → ガイドの縁": near("roller", "guide"),
        "ローラー → レールの面": near("roller", "rail"), "シャーシ → ガイド": near("cart_chassis", "guide"),
        "ホールセンサー → T 字の磁石（感じる所まではこれ＋0.4）": near("cart_sensor_hall", "tee_mag"), "センサーの台 → T 字の部品": near("cart_sensor", "tee")}
for k, v in gaps.items():
    print(f"  {k}: {v[0]} mm")

print("== 台車の部品どうし")
E = cart(m.LEN / 2, m.FLY, 0, True)
box = {k: v.BoundingBox() for k, v in E.items()}
touch = lambda a, b: all(getattr(a, k + "min") < getattr(b, k + "max") and getattr(b, k + "min") < getattr(a, k + "max") for k in "xyz")
names = list(E)
for n, i in enumerate(names):
    for j in names[n + 1:]:
        if touch(box[i], box[j]):
            vol = E[i].intersect(E[j]).Volume()
            if vol > 0.05:
                bad += 1
                print("  食い込み", i, j, round(vol, 2))
plate = "cart_cover_mid" if DISC else "cart_tray_plate"
print("  センサーの台 → 基板の台:", dist({"a": E["cart_sensor_stand"], "b": E[plate]}, "a", "b"), "mm")
if DISC:
    d = lambda a, b: min(E[i].distance(E[j]) for i in E for j in E if i.startswith(a) and j.startswith(b))
    print(f"  推進用の磁石（かさ上げ）→ 押さえ板: {d('cart_riser' if DISC == 2 else 'magnet', 'cart_cover'):.2f} mm、磁石 → シャーシ: {d('magnet', 'cart_chassis'):.2f} mm、前の半分 → 後ろの半分: {d('cart_chassis_front', 'cart_chassis_rear'):.2f} mm")
print("== 台車を動かしたとき（食い込みの体積）")
END = 30.0
for name, x, z, y in (("中央・高さ 2.0", m.LEN / 2, 2.0, 0), ("中央・高さ 5.0", m.LEN / 2, 5.0, 0), ("左の壁", m.LEN / 2, m.FLY, 0.3), ("右の壁", m.LEN / 2, m.FLY, -0.3),
                      ("始まり側で止まる位置", 114 + END, m.FLY, 0), ("終わり側で止まる位置", m.LEN - 114 - END, m.FLY, 0),
                      ("始まり側のストッパーに当たる位置", 114 + m.STOP_FACE, m.FLY, 0), ("終わり側のストッパーに当たる位置", m.LEN - 114 - m.STOP_FACE, m.FLY, 0)):
    hit = []
    for i, u in cart(x, z, y).items():
        bu = u.BoundingBox()
        for j, v in F.items():
            bv = v.BoundingBox()
            if all(getattr(bu, k + "min") < getattr(bv, k + "max") and getattr(bv, k + "min") < getattr(bu, k + "max") for k in "xyz"):
                vol = u.intersect(v).Volume()
                if vol > 0.05:
                    hit.append((i, j, round(vol, 2)))
    bad += len(hit)
    print(f"  {name}: {hit[:4] or 'なし'}")
print("\n合格" if not bad else f"\n食い込み {bad} か所")
sys.exit(1 if bad else 0)
