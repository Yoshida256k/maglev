"""テスト用の台車：推進用の磁石も、手持ちの丸磁石（ダイソー φ13 × 2.4 mm）だけで作る（docs/decisions/011）

座標は test_rail_model.py と同じ（x が前、y はコイルの中心線が 0）。z は台車の下面が 0。
- 印刷は人に頼むので、どの部品も 180 × 180 mm の台に収まり、サポートなしで出せる形にする（printable() で確かめる）
- シャーシは同じ形を 2 個印刷し、片方を 180° 回して真ん中でつなぐ。half() が前の半分
- 推進用は 1 極に 6 か所（前後 2 × 横 3）、1 か所に 2 枚か 3 枚。同じ向きの磁石が並ぶので、横へ押し合い（2 枚で約 10 N、3 枚で約 18 N）、
  浮くと上へ飛び出そうとする。横の力は穴の壁、上への力はツメ（仮留め）と押さえ板（本留め）で受ける

使い方：python disc_cart.py              → out/disc_cart/ に印刷用の STL・STEP と、印刷の依頼書を入れた ZIP（約 30 秒）
        python disc_cart.py --hole 13.7  → 磁石の穴の直径を変える（試し片で決める）
"""
import argparse
import functools
import os
import sys
import zipfile
import cadquery as cq
import forces as f
import test_rail_model as m
from test_rail_model import box, cyl

OUT = os.path.join(m.OUT, "disc_cart")
SHEET = os.path.join(m.HERE, "印刷の依頼.md")
L, W = m.CART_L / 2, m.CART_W / 2
HOLE = 13.5                            # 磁石の穴の直径。片側 0.25 mm のすき間
FLOOR = f.DRV_UP                       # 推進用の磁石の下に残す板（0.2 mm × 3 層）
STACK = 3 * f.DISC_T                   # 穴に入る高さ（3 枚分）。2 枚のときは、かさ上げの円板を上に入れる
RING, RING_H = 1.6, FLOOR + STACK - 0.2   # 穴のまわりの壁
# ツメ：穴の外側（前後の向き）に 1 本ずつ。磁石は壁で止まり、ツメは押さない
CLAW_W, CLAW_T, CLAW_GAP, CLAW_BACK = 5.0, 1.0, 0.8, 0.15      # 幅、厚さ、両わきのすき間、壁より引っ込める量
CLAW_Z0, CLAW_Z1, CLAW_TIP = 1.0, FLOOR + STACK + 0.1, 6.4     # 根元の高さ、先が出始める高さ、穴の中心から先まで
COVER_Z, COVER_T, PAD_GAP = 9.6, 1.6, 0.1                      # 押さえ板の下面の高さ、厚さ、磁石とのすき間
POST_MID, POST_END = [(7.5, -14.5), (7.5, 14.5), (49.5, 0)], [(64.5, -14.5), (64.5, 14.5), (105.5, 0)]   # 押さえ板を留める柱
JOIN_T, JOIN_Z, JOIN_Y = 3.0, 4.6, (-45, -35, 35, 45)          # 合わせ目の壁の厚さと、ねじの高さ・位置
KEY_Y, KEY = 8.0, (10.0, 2.5)                                  # 位置決めの凸と凹：中心、幅と出っ張り
RIB_Y = 23.65                                                  # 縦のリブの中心
TRAY_DX = 16.0                                                 # S3・IMU・電池を、角形の台車より前にずらす量（台の真ん中に置く）
SCREW = 1.45                                                   # M3 をねじ込む穴の半径


def pocket(s, x, y, out, hole=HOLE):
    """推進用の磁石 1 か所。out は極の外側の向き（+1 が前）。ツメは、穴を全部あけてから足すので別に返す"""
    s = s.union(cyl(hole / 2 + RING, 0, RING_H, x, y))
    cut = cyl(hole / 2, FLOOR, 20, x, y).union(cyl(1.5, 0, 20, x, y))            # 小さい穴は、磁石を下から押し出すため
    r = hole / 2 + CLAW_BACK
    w = CLAW_W / 2 + CLAW_GAP
    cut = cut.union(box(*sorted((x + out * 4, x + out * (hole / 2 + RING + 0.6))), y - w, y + w, CLAW_Z0, 20))
    tip = (cq.Workplane("XZ").polyline([(r, CLAW_Z0 - 0.4), (r + CLAW_T, CLAW_Z0 - 0.4), (r + CLAW_T, CLAW_Z1 + 1.4), (r, CLAW_Z1 + 1.4),
                                        (CLAW_TIP, CLAW_Z1 + 0.7), (CLAW_TIP, CLAW_Z1 + r - CLAW_TIP), (r, CLAW_Z1)]).close().extrude(CLAW_W / 2, both=True))
    return s, cut, (tip if out > 0 else tip.mirror("YZ")).translate((x, y, 0))


def lev_tube(r, r_top, z):
    """浮上磁石の穴（と、その外側）。天井は 45° の円すいで、サポートがいらない。磁石とスペーサーは、ふちが円すいに当たって LEV_POCKET の深さで止まる"""
    return cyl(r, 0, z).union(cq.Workplane("XY").workplane(offset=z).circle(r).workplane(offset=r - r_top).circle(r_top).loft())


@functools.lru_cache(None)
def half(hole=HOLE):
    """シャーシの前の半分。後ろは 180° 回した同じもの"""
    s = box(0, L, -W, W, 0, m.SKIN).edges("|Z and >X").fillet(2)
    win = lambda x0, x1, y0, y1: [box(x0, x1, *sorted((k * y0, k * y1)), -1, 5).edges("|Z").fillet(2) for k in (-1, 1)]
    for w in win(9, 53, 26, 47) + win(60, 80, 26, 36) + win(88, 108, 26, 36) + win(47, 54, 6, 20) + win(103, 110, 6, 20) + [box(60, 68.5, -9, 9, -1, 5).edges("|Z").fillet(2)]:
        s = s.cut(w)
    # リブと、合わせ目の壁
    for k in (-1, 1):
        s = s.union(box(0, L - 1, *sorted((k * (RIB_Y - 0.8), k * (RIB_Y + 0.8))), 0, m.RIB_H))
        s = s.union(box(0, L - 14, *sorted((k * (W - m.WALL), k * W)), 0, m.RIB_H - 3))
        s = s.union(box(0, 57, *sorted((k * 30 - 0.8, k * 30 + 0.8)), 0, m.RIB_H)).union(cyl(3.6, 0, m.RIB_H, m.STAND_BOSS[0], k * -m.STAND_BOSS[1]))   # 位置センサーの台を留める所
        s = s.union(box(83.2, 84.8, *sorted((k * RIB_Y, k * W)), 0, m.RIB_H))
    s = s.union(box(56.2, 57.8, -W, W, 0, m.RIB_H)).union(box(L - m.WALL - 0.01, L - 0.01, -38, 38, 0, m.RIB_H)).union(box(0, JOIN_T, -W, W, 0, m.RIB_H))
    s = s.union(box(0, JOIN_T + 2.6, -KEY_Y - KEY[0] / 2 - 2, -KEY_Y + KEY[0] / 2 + 2, 0, m.RIB_H))      # 凹の後ろ
    for x, y in POST_MID + POST_END:
        s = s.union(cyl(3.6, 0, COVER_Z, x, y))
    for k in (-1, 1):
        s = s.union(cyl(5, 0, 5, m.ROLL_X * 0.999, k * (m.ROLL_Y - 1.4)).intersect(box(0, L, -W, W, 0, 5)))
        for x in f.LEV_X[2:]:
            s = s.union(lev_tube(hole / 2 + m.WALL, 3.1, f.LEV_POCKET + 0.6).translate((x, k * f.LEV_Y, 0)).intersect(box(0, L, -W, W, 0, 30)))
    cuts, claws = [], []
    for px in f.DRV_X[2:]:
        for dx, dy in f.DISC_AT:
            s, c, claw = pocket(s, px + dx, dy, 1 if dx > 0 else -1, hole)
            cuts.append(c), claws.append(claw)
    for c in cuts:
        s = s.cut(c)
    for c in claws:
        s = s.union(c)
    for k in (-1, 1):
        for x in f.LEV_X[2:]:
            s = s.cut(lev_tube(hole / 2, 1.5, f.LEV_POCKET - (hole / 2 - f.R_DISC)).translate((x, k * f.LEV_Y, 0))).cut(cyl(1.5, 0, 30, x, k * f.LEV_Y))
        s = s.cut(cyl(1.7, 0, 20, m.ROLL_X, k * m.ROLL_Y)).cut(cyl(SCREW, 2, 20, m.STAND_BOSS[0], k * m.STAND_BOSS[1]))
    for x, y in POST_MID + POST_END:
        s = s.cut(cyl(SCREW, 2, 20, x, y))
    # 合わせ目：下の角は、最初の層が広がっても当たらないように落とす。凸は前の半分の左、凹は右（回すとかみ合う）
    s = s.cut(cq.Workplane("XZ").polyline([(0, 0), (0.5, 0), (0, 0.5)]).close().extrude(W + 1, both=True))
    s = s.union(box(-KEY[1], 1, KEY_Y - KEY[0] / 2, KEY_Y + KEY[0] / 2, 0, m.RIB_H).edges("|Z and <X").chamfer(0.8).faces("<Z").edges("<X").chamfer(0.4))
    s = s.cut(box(-1, KEY[1] + 0.4, -KEY_Y - KEY[0] / 2 - 0.25, -KEY_Y + KEY[0] / 2 + 0.25, -1, 20))
    for y in JOIN_Y:
        s = s.cut(cq.Workplane("YZ").circle(1.7).extrude(JOIN_T + 1).translate((-0.5, y, JOIN_Z)))
    return s.clean()


def _cover(x0, x1, w, screws, spots):
    s = box(x0, x1, -w, w, COVER_Z, COVER_Z + COVER_T).edges("|Z").fillet(3)
    for x, y in spots:
        s = s.union(cyl(4, FLOOR + STACK + PAD_GAP, COVER_Z, x, y))
    for x, y in screws:
        s = s.cut(cyl(1.7, 0, 20, x, y))
    return s


@functools.lru_cache(None)
def cover_mid():
    """中央の 2 極の押さえ板。S3・IMU・電池を載せる台と、合わせ目の補強を兼ねる"""
    s = _cover(-53.5, 53.5, 21, [(k * x, y) for k in (-1, 1) for x, y in POST_MID], [(px + dx, dy) for px in f.DRV_X[1:3] for dx, dy in f.DISC_AT])
    for x in (-32, -12):                                                          # 電池を結束バンドで留める穴
        for y in (-13.5, 13.5):
            s = s.cut(box(x - 2, x + 2, y - 0.9, y + 0.9, 0, 20))
    return s.clean()


@functools.lru_cache(None)
def cover_end():
    """端の 1 極の押さえ板"""
    return _cover(60.7, 109.3, 19, POST_END, [(f.DRV_X[3] + dx, dy) for dx, dy in f.DISC_AT]).clean()


@functools.lru_cache(None)
def riser():
    """かさ上げの円板。磁石が 2 枚のとき、上に 1 枚入れる"""
    return cyl(6.3, 0, f.DISC_T).cut(cyl(1.5, 0, f.DISC_T))


def pusher():
    """磁石を奥まで押す棒。ツメの間を通る太さ"""
    return cyl(11, 0, 22).union(cyl(5.8, 22, 34)).faces(">Z").edges().chamfer(0.5)


def test_piece():
    """はめ合いの試し片：磁石の穴 3 通り（直径 13.3・13.5・13.7 が 2 か所ずつ。横の点の数が 1・2・3）と、M3 をねじ込む柱"""
    s = box(-20, 20, -24, 24, 0, m.SKIN).edges("|Z").fillet(2).union(cyl(3.6, 0, COVER_Z, -16, -7.25)).union(cyl(3.6, 0, COVER_Z, 16, 7.25))
    cuts, claws = [], []
    for dx, dy in f.DISC_AT:
        s, c, claw = pocket(s, dx, dy, 1 if dx > 0 else -1, HOLE + 0.2 * round(dy / f.DISC_PITCH))
        cuts.append(c), claws.append(claw)
    for c in cuts:
        s = s.cut(c)
    for c in claws:
        s = s.union(c)
    for k in (-1, 0, 1):
        for i in range(k + 2):
            s = s.cut(cyl(0.8, 0.8, 5, 17.9, k * f.DISC_PITCH - 3.4 + 0 * i + 2.4 * i))
    for x, y in ((-16, -7.25), (16, 7.25)):
        s = s.cut(cyl(SCREW, 2, 20, x, y))
    return s.clean()


# 印刷する部品：名前 → (作る関数, 個数, 印刷する向きに直すための x 軸まわりの回転 [°])
PRINT = {"1_test_piece": (test_piece, 1, 0), "2_chassis_half": (half, 2, 0), "3_cover_mid": (cover_mid, 1, 180), "4_cover_end": (cover_end, 2, 180),
         "5_riser": (riser, 27, 0), "6_pusher": (pusher, 1, 0)}
REUSE = {"7_roller": (m.roller, 4, 180), "8_spacer": (m.spacer, 40, 0), "9_stopper": (m.stopper, 2, 180), "10_sensor_stand": (m.sensor_stand, 1, 90), "11_sensor_test": (m.sensor_test, 1, 90)}   # 角形の台車と同じもの


def on_bed(s, turn):
    s = s.rotate((0, 0, 0), (1, 0, 0), turn) if turn else s
    b = s.val().BoundingBox()
    return s.translate((-(b.xmin + b.xmax) / 2, -(b.ymin + b.ymax) / 2, -b.zmin))


def overhang(s, limit=45):
    """サポートなしで出せない張り出し（45° より寝た下向きの面。台に着く面を除く）を、高さごとの面積 [mm2] にまとめる"""
    import math
    v, tri = s.val().tessellate(0.05, 0.2)
    out = {}
    for t in tri:
        a, b, c = (v[i] for i in t)
        n = (b - a).cross(c - a)
        z = min(a.z, b.z, c.z)
        if n.Length > 1e-9 and z > 0.05 and n.z / n.Length < -math.sin(math.radians(limit)) - 0.01:
            out[round(z, 1)] = out.get(round(z, 1), 0) + n.Length / 2
    return {z: round(a, 1) for z, a in sorted(out.items()) if a > 0.5}


def add_cart(asm, p, layers=2):
    """test_rail_model.add_cart から呼ばれる。シャーシ・推進用の磁石・押さえ板・ねじを足す。p は台車の座標の形を置く関数"""
    turn = lambda s: s.rotate((0, 0, 0), (0, 0, 1), 180)
    blue, plate, screw = cq.Color(0.20, 0.42, 0.85), cq.Color(0.90, 0.90, 0.86), cq.Color(0.80, 0.68, 0.35)
    h, e = half(), cover_end()
    asm.add(p(h), name="cart_chassis_front", color=blue)
    asm.add(p(turn(h)), name="cart_chassis_rear", color=cq.Color(0.30, 0.55, 0.92))
    for i, px in enumerate(f.DRV_X):
        for k, (dx, dy) in enumerate(f.DISC_AT):
            asm.add(p(cyl(f.R_DISC, 0, layers * f.DISC_T), px + dx, dy, FLOOR), name=f"magnet_drive_{i + 1}_{'NS'[i % 2]}_{k + 1}", color=(m.RED, m.BLUE)[i % 2])
            if layers == 2:
                asm.add(p(riser(), px + dx, dy, FLOOR + 2 * f.DISC_T), name=f"cart_riser_{i + 1}_{k + 1}", color=plate)
    asm.add(p(cover_mid()), name="cart_cover_mid", color=plate)
    asm.add(p(e), name="cart_cover_front", color=plate)
    asm.add(p(turn(e)), name="cart_cover_rear", color=plate)
    head = cyl(2.9, 0, 2.2).union(cyl(1.4, -7, 0))                                # M3 × 8 なべねじ
    for n, (x, y) in enumerate([(k * x, k * y) for k in (-1, 1) for x, y in POST_MID + POST_END]):
        asm.add(p(head, x, y, COVER_Z + COVER_T), name=f"cart_screw_{n + 1}", color=screw)
    bolt = cq.Workplane("YZ").circle(1.4).extrude(13).translate((-6.5, 0, 0)).union(cq.Workplane("YZ").circle(2.9).extrude(2.2).translate((JOIN_T, 0, 0))).union(
        cq.Workplane("YZ").polygon(6, 6.35).extrude(2.4).translate((-JOIN_T - 2.4, 0, 0)))
    for n, y in enumerate(JOIN_Y):
        asm.add(p(bolt, 0, y, JOIN_Z), name=f"cart_bolt_{n + 1}", color=screw)


def weights(layers=2):
    """部品の重さの見込み [g]。樹脂は中まで詰めたとき（1.24 g/cm3）"""
    g = lambda s: s.val().Volume() / 1000 * 1.24
    disc = 3.1416 * f.R_DISC ** 2 * f.DISC_T / 1000 * 7.5
    n = round((f.LEV_POCKET - f.DISC_T - f.DISC_LEV_UP[layers]) / f.SPACER)
    w = {"シャーシ": 2 * g(half()), "押さえ板": g(cover_mid()) + 2 * g(cover_end()), "かさ上げ": 24 * g(riser()) * (layers == 2), f"推進用の磁石 {24 * layers}": 24 * layers * disc,
         "浮上磁石 8": 8 * disc, "ローラー 4": 4 * g(m.roller()), f"スペーサー {8 * n}": 8 * n * g(m.spacer()), "S3・IMU・電池・配線（仮）": 35.0, "ねじ（真ちゅうなら）": 14.0}
    return w


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--hole", type=float, default=HOLE, help="磁石の穴の直径 [mm]。試し片で決める")
    ap.add_argument("--hall-fit", type=float, default=0.0, help="センサーの台の、49E をはめる所をゆるめる量 [mm]。試し片の点 1 個 = -0.15、2 個 = 0、3 個 = 0.15")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    files, bad = [], 0
    for fit in sorted({*m.HALL_FITS, a.hall_fit}):
        res = m.hall_check(fit)
        bad += sum(not ok for *_, ok in res)
        print(f"49E のはめ合い {fit:+.2f} mm：" + "、".join(f"{'' if ok else '【NG】'}{n} {v:.2f}" for n, v, ok in res))
    for name, (make, n, turn) in {**PRINT, **REUSE}.items():
        s = on_bed(make(a.hole) if make is half else make(a.hall_fit) if make is m.sensor_stand else make(), turn)
        b, hang = s.val().BoundingBox(), overhang(s)
        ok = s.val().isValid() and s.solids().size() == 1 and max(b.xlen, b.ylen) <= 180
        bad += not ok
        path = os.path.join(OUT, f"{name}_x{n}")
        cq.exporters.export(s, path + ".stl", tolerance=0.03, angularTolerance=0.15)
        cq.exporters.export(s, path + ".step")
        files += [path + ".stl", path + ".step"]
        print(f"{'OK' if ok else 'NG'}  {name} × {n}：{b.xlen:.1f} × {b.ylen:.1f} × {b.zlen:.1f} mm、1 個 {s.val().Volume() / 1000 * 1.24:.1f} g。寝た張り出し（高さ: 面積 mm2）{hang or 'なし'}")
    for k in (2, 3):
        w = weights(k)
        print(f"重さの見込み（{k} 枚重ね）：" + "、".join(f"{i} {v:.0f} g" for i, v in w.items() if v) + f"。合計 {sum(w.values()):.0f} g（位置センサーを付けると ＋{m.sensor_weight():.0f} g）。forces.py の値 {f.DISC_MASS[k] * 1000:.0f} g")
    with zipfile.ZipFile(os.path.join(OUT, "disc_cart_print.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        for p in files:
            z.write(p, os.path.basename(p))
        z.write(SHEET, os.path.basename(SHEET))
        z.write(os.path.join(m.HERE, "images", "t_disc_print.png"), "images/t_disc_print.png")   # 依頼書から見える場所
    print(f"{OUT} に書き出した（穴 φ{a.hole}、49E のはめ合い {a.hall_fit:+.2f}）")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
