"""最初の試験用レールのモデル（メンバーの CAD ＋ 足した部品。docs/decisions/008）

単位 mm。x がレールに沿った向き（+x が前）で、1 枚目のレールの端が x = 0（firmware/s3 の位置と同じ）。
y はコイルの中心線が 0、z はレールの上面が 0。
- メンバーの部品は、parts/ の STEP をそのまま読む（Git には入っていない。README を参照）
- ここで作る部品：台車のシャーシ、スペーサー、皿ねじ用のローラー、基板の台、両端のストッパー、位置センサーの台（後付け。docs/decisions/009）
- 磁石の位置と引っ込める量は forces.py で決めた値を使う

使い方：python test_rail_model.py    → out/ に印刷用の STL・STEP と、組み立てた STEP
"""
import functools
import os
import sys
import cadquery as cq
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "common"))
import electronics as el
import forces as f

PARTS, OUT = os.path.join(HERE, "parts"), os.path.join(HERE, "out")
N_RAIL = 3
LEN = f.RAIL * N_RAIL
MAG_T = f.DISC_T                       # 丸磁石の厚さ（商品ページの値）
Y0, Z0 = 59.5, 14.0                    # メンバーの組み立ての座標から、このモデルの座標へ
# ---------- 台車 ----------
CART_L, CART_W = 228.0, 107.6          # もとの枠と同じ
ROLL_X, ROLL_Y, ROLL_R, ROLL_T = 110.3, 50.1, 9.1, 2.0
SKIN, WALL, RIB_H = 1.6, 1.6, 8.0      # 底の板、壁とリブの厚さ、リブの高さ
DRV_GAP = 0.2                          # 駆動磁石と壁のすき間（片側）
DISC_HOLE = 13.4                       # 丸磁石（φ13）の穴
BOSS_H = f.LEV_POCKET + 1.5
N_SPACER = round((f.LEV_POCKET - MAG_T - f.LEV_UP) / f.SPACER)   # 浮上磁石 1 個に入れるスペーサーの枚数
POST = [(-54, -14.6), (-54, 14.6), (23, -14.6), (23, 14.6)]     # 基板の台を留める柱（駆動磁石の横の壁につながる）
POST_H = f.DRV_UP + f.DRV[2] + 0.6
TRAY = (84.0, 46.0, 1.6, -16.0)        # 基板の台：長さ、幅、厚さ、中心の x
FLY = 3.5                              # 図に描く浮く高さ（動く範囲は 2〜5）
# ---------- 位置センサー（後付け）：メンバーの T 字の部品（1 個に丸磁石 2 枚）を、台車のホールセンサー 6 個で読む ----------
TEE = range(1, 8)                      # T 字の部品を付けるコイル（0 から数える）。両端は付けない（ねじ穴をストッパーで使う）
TEE_FACE, TEE_Z = -54.5, 50.25         # 磁石 1 枚の面の y と、磁石の中心の高さ（メンバーの CAD）
TEE_STACK = 2                          # 重ねる枚数。面は 1 枚ごとに 2.4 mm センサーへ近づく（hall_field.py）
HALL_N, HALL_PITCH = 6, 12.7           # 個数と間隔。磁石の間隔 76 mm のほぼ 1/6
HALL_GAP = 15.0                        # 磁石 1 枚の面からセンサーの中の感じる所まで
HALL_H = TEE_Z - FLY                   # 台車の下面から、感じる所までの高さ
HALL_IN = 0.4                          # 型番の面から感じる所まで【仮。49E】
# 49E の寸法の範囲（TO-92S。Diodes AH49E の 2 種と SEC SS49E のデータシート）。型番の面は、左右が 45° に落ちている
HALL_W, HALL_TALL, HALL_THICK, HALL_FACE = (3.9, 4.2), (2.9, 3.28), (1.42, 1.68), (2.2, 2.68)   # 幅、高さ、厚さ、型番の面の幅
HALL_TOP = 1.25                        # 本体の上の縁から感じる所まで
LEAD_P, LEAD_L, LEAD_W = 1.27, (13.5, 15.5), 0.51     # 足の間隔、長さ、太さの最大
LEAD_D = (0.70, 1.30)                  # 足のある深さ（型番の面から）
# 49E をはめる所（1 個分。u = 前後、v = 感じる所からの高さ、d = 台の前の面からの深さ）
SEAT_W, SEAT_LIP = 4.30, 3.45          # はめる所の幅、ツメの先どうしの間（印刷の具合で --hall-fit だけ広げる）
HALL_FITS = (-0.15, 0.0, 0.15)          # 試し片の 3 通り
SEAT_V, SEAT_D = (-2.1, HALL_TOP + 0.1), 1.85         # 下と上の縁、深さ
ARM_T, ARM_ROOT, ARM_FREE = 1.1, 6.9, 0.8             # ツメの腕の太さ、付け根の高さ、外側に開けるすき間
STRIP = 1.65                           # 49E の背を受ける帯の幅の半分（この外側は切り抜いて、腕を動けるようにする）
PIN_V = (-3.6, -5.7, -7.8)             # 1・2・3 番の足の穴の高さ。段を変えて、穴の間の壁を厚くする
PIN_HOLE, PIN_GROOVE = (0.9, 1.2), (0.8, 1.6)         # 穴（幅×高さ）、前の面の溝（幅×深さ）
STAND_T, STAND_LEG, STAND_BOSS = 3.2, 2.4, (28.0, -30.0)   # 49E を付ける所の厚さ、脚の厚さ、シャーシに留めるねじ
STAND_V = (-10.0, 11.3)                # 49E を付ける板の下と上の縁
STAND_L = (HALL_N - 1) / 2 * HALL_PITCH + SEAT_W / 2 + ARM_T + ARM_FREE + 1.8      # 台の長さの半分
STAND_Y = TEE_FACE + HALL_GAP - HALL_IN                # 台の前の面。49E の型番の面とそろう
hall_x = lambda k: (k - (HALL_N - 1) / 2) * HALL_PITCH  # k 番目（0 から。0 が後ろで GPIO1）
# ---------- ストッパー ----------
STOP_FACE, SPONGE = 12.0, 8.0          # レールの端からスポンジの面まで、スポンジの厚さ
STOP_HOLE = (23.5, 57.0)               # ガイドの上のねじ穴（メンバーの CAD）

RED, BLUE = cq.Color(0.82, 0.16, 0.16), cq.Color(0.16, 0.28, 0.80)
box = lambda x0, x1, y0, y1, z0, z1: cq.Workplane("XY").box(x1 - x0, y1 - y0, z1 - z0, centered=False).translate((x0, y0, z0))
cyl = lambda r, z0, z1, x=0, y=0: cq.Workplane("XY").circle(r).extrude(z1 - z0).translate((x, y, z0))


def load(name):
    path = os.path.join(PARTS, name + ".step")
    if not os.path.exists(path):
        sys.exit(f"{path} がない。メンバーの STEP を cad/test_rail/parts/ に置く（README を参照）")
    return cq.importers.importStep(path).solids().vals()


def chassis():
    l, w = CART_L / 2, CART_W / 2
    s = box(-l, l, -w, w, 0, SKIN).edges("|Z").fillet(2)
    iy = f.DRV[1] / 2 + DRV_GAP                                   # 駆動磁石の横の壁の内側
    ix = f.DRV[0] / 2 + DRV_GAP
    wx = (min(abs(a - b) for a in f.DRV_X for b in f.DRV_X if a != b) - 2 * ix) / 2      # となりの磁石までの半分
    # 軽くするための窓（磁石・リブ・ローラーの所は残す）
    for x0, x1 in ((-55, -3), (3, 55)):
        for y0, y1 in ((-46, -iy - WALL - 4), (iy + WALL + 4, 46)):
            s = s.cut(box(x0, x1, y0, y1, 0, SKIN).edges("|Z").fillet(4))
    for x in (-57, 0, 57):
        s = s.cut(box(x - wx + WALL + 1.5, x + wx - WALL - 1.5, -iy + 1, iy - 1, 0, SKIN).edges("|Z").fillet(3))
    # 縦のリブ：駆動磁石の両側と、台車の外側
    for sy in (-1, 1):
        s = s.union(box(-l + 1, l - 1, *sorted((sy * iy, sy * (iy + WALL))), 0, RIB_H))
        s = s.union(box(-l + 14, l - 14, *sorted((sy * (w - WALL), sy * w)), 0, RIB_H - 3))
    # 横のリブ
    for x in (-l + WALL / 2 + 0.01, -84, -57, 0, 57, 84, l - WALL / 2 - 0.01):
        y = w if abs(x) < 100 else 38
        s = s.union(box(x - WALL / 2, x + WALL / 2, -y, -iy, 0, RIB_H)).union(box(x - WALL / 2, x + WALL / 2, iy, y, 0, RIB_H))
    for x in f.DRV_X:                                             # 駆動磁石の前後の壁
        for sx in (-1, 1):
            s = s.union(box(*sorted((x + sx * ix, x + sx * (ix + WALL))), -iy, iy, 0, RIB_H))
    for x in (-1, 1):
        for y in (-1, 1):
            s = s.union(cyl(5, 0, 5, x * ROLL_X * 0.999, y * (ROLL_Y - 1.4)).intersect(box(-l, l, -w, w, 0, 5)))
    for x, y in POST:
        s = s.union(cyl(3.6, 0, POST_H, x, y))
    bx, by = STAND_BOSS                                           # 位置センサーの台を留める所
    s = s.union(box(-57, 57, by - WALL / 2, by + WALL / 2, 0, RIB_H))
    for sx in (-1, 1):
        s = s.union(cyl(3.6, 0, RIB_H, sx * bx, by))
    for x in f.LEV_X:
        for y in (-f.LEV_Y, f.LEV_Y):
            s = s.union(cyl(DISC_HOLE / 2 + WALL, 0, BOSS_H, x, y).intersect(box(-l, l, -w, w, 0, BOSS_H)))
    # 穴
    for x in f.DRV_X:
        s = s.cut(box(x - ix, x + ix, -iy, iy, f.DRV_UP, 20))
    for x in f.LEV_X:
        for y in (-f.LEV_Y, f.LEV_Y):
            s = s.cut(cyl(DISC_HOLE / 2, 0, f.LEV_POCKET, x, y)).cut(cyl(1.5, 0, 20, x, y))   # 上の小さい穴は、磁石を押し出して外すため
    for x in (-1, 1):
        for y in (-1, 1):
            s = s.cut(cyl(1.7, 0, 20, x * ROLL_X, y * ROLL_Y))
    for x, y in POST + [(-bx, by), (bx, by)]:
        s = s.cut(cyl(1.45, 2, 20, x, y))
    return s.clean()


def spacer():
    return cyl(6.5, 0, f.SPACER).cut(cyl(1.5, 0, f.SPACER))


def roller():
    """もとのローラーと同じ大きさで、皿ねじ（M3）の頭が下に出ないもの"""
    s = cyl(ROLL_R, 0, ROLL_T).cut(cyl(1.6, 0, ROLL_T))
    return s.cut(cq.Workplane("XY").circle(3.1).workplane(offset=1.6).circle(1.6).loft())


def tray():
    l, w, t, x = TRAY
    s = box(x - l / 2, x + l / 2, -w / 2, w / 2, 0, t).edges("|Z").fillet(2)
    for px, py in POST:
        s = s.cut(cyl(1.7, 0, t, px, py))
    return s


def _slot(u, v, w, h, d0, d1):
    """角の丸い縦長の穴（d の向きに抜く）"""
    return cq.Workplane("XZ").center(u, v).slot2D(h, w, 90).extrude(-(d1 - d0)).translate((0, d0, 0))


@functools.lru_cache(None)
def hall_seat(fit=0.0):
    """49E を 1 個はめる所の切り抜き。前（d = 0）から押すと左右の腕が開き、45° の面にツメがかかる。

    足は 1 本ずつ溝を通り、段を変えた穴から裏へ出る。前の面を下にして、サポートなしで印刷できる形"""
    w, lip, (v0, v1), t = (SEAT_W + fit) / 2, (SEAT_LIP + fit) / 2, SEAT_V, STAND_T
    out = w + ARM_T
    body = cq.Workplane("XY").polyline([(-lip - 0.4, 0), (-lip, 0.45), (-w, 0.45 + w - lip), (-w, SEAT_D), (w, SEAT_D), (w, 0.45 + w - lip), (lip, 0.45), (lip + 0.4, 0)]).close().extrude(v1 - v0).translate((0, 0, v0))
    s = body.union(box(-STRIP, STRIP, 0, 0.01, v0, v0 + 0.01))
    for k in (-1, 1):
        s = s.union(box(*sorted((k * STRIP, k * w)), SEAT_D - 0.1, t, v0, v1)).union(box(*sorted((k * STRIP, k * w)), 0, t, v1 - 0.01, ARM_ROOT))      # 腕の内側
        s = s.union(box(*sorted((k * out, k * (out + ARM_FREE))), 0, t, v0 - 0.5, ARM_ROOT)).union(box(*sorted((k * STRIP, k * (out + ARM_FREE))), 0, t, v0 - 0.5, v0 + 0.2))   # 腕の外側と先
    for p, v in zip((-1, 0, 1), PIN_V):
        s = s.union(box(p * LEAD_P - PIN_GROOVE[0] / 2, p * LEAD_P + PIN_GROOVE[0] / 2, 0, PIN_GROOVE[1], v, v0 + 0.01)).union(_slot(p * LEAD_P, v, *PIN_HOLE, 0, t))
    return s


def hall_sensor(size=0.5, tail=None):
    """49E（本体、足 3 本）。size は寸法の範囲の中の位置（0 = 最小、1 = 最大）。足は、裏へ出すように曲げた形"""
    pick = lambda r: r[0] + (r[1] - r[0]) * size
    w, h, t, face = pick(HALL_W) / 2, pick(HALL_TALL), pick(HALL_THICK), pick(HALL_FACE) / 2
    top = HALL_TOP if h <= 3.2 else SEAT_V[1]
    body = cq.Workplane("XY").polyline([(-face, 0), (-w, w - face), (-w, t), (w, t), (w, w - face), (face, 0)]).close().extrude(h).translate((0, 0, top - h))
    legs = []
    for p, v in zip((-1, 0, 1), PIN_V):
        u, a, (d0, d1) = p * LEAD_P, 0.22, (0.78, 1.18)
        end = STAND_T + (tail or 5.0)
        legs.append(box(u - a, u + a, d0, d1, v - 0.2, top - h).union(box(u - a, u + a, d0, end, v - 0.2, v + 0.2)))
    return body, legs


def hall_check(fit=0.0):
    """はめ合いの検査。49E の寸法の範囲の両端で調べる。(項目, 値, 合格か) の一覧"""
    import math
    lip, w = SEAT_LIP + fit, SEAT_W + fit
    grip = (HALL_W[0] - lip) / 2                                  # いちばん細い 49E に、片側でかかる量
    push = (HALL_W[1] - lip) / 2                                  # いちばん太い 49E をはめるときの、片側の開き
    arm = ARM_ROOT - (SEAT_V[0] + HALL_TOP) / 2                   # 付け根からツメの中央まで
    strain = 1.5 * ARM_T * push / arm ** 2 * 100
    block = box(-HALL_PITCH / 2, HALL_PITCH / 2, 0, STAND_T, *STAND_V).cut(hall_seat(fit))
    fixed = block.intersect(box(-STRIP, STRIP, -1, 9, -99, 99))   # 腕を除いた、動かない所
    hit = 0.0
    for size in (0, 1):
        b, legs = hall_sensor(size)
        hit += sum(max(0.0, v) for v in [fixed.intersect(b).val().Volume() if fixed.intersect(b).solids().size() else 0.0] + [block.intersect(q).val().Volume() if block.intersect(q).solids().size() else 0.0 for q in legs])
    drop = [HALL_TOP - HALL_TALL[0] - v for v in PIN_V]           # 本体の下から、曲げる所まで
    bend = min(HALL_TOP + 0.1 - HALL_TALL[1] - v for v in PIN_V) - 0.5     # 本体から曲げ始めまで（曲げの半径 0.5）
    tail = LEAD_L[0] - max(drop) - (STAND_T - sum(LEAD_D) / 2)
    gap = math.hypot(LEAD_P, PIN_V[0] - PIN_V[1])
    wall = gap - PIN_HOLE[1]                                      # 穴の長いほうで見た、控えめな値
    return [("ツメのかかり（片側）[mm]", grip, grip >= 0.149), ("はめるときの腕のひずみ [%]", strain, strain <= 1.5), ("腕の開き [mm]（すき間は %.1f）" % ARM_FREE, push, push < ARM_FREE - 0.2),
            ("はめた後の横のすき間（いちばん太いもの）[mm]", w - HALL_W[1], w - HALL_W[1] >= -0.051), ("動かない所・足との食い込み [mm3]", hit, hit < 0.01),
            ("本体から足の曲げ始めまで [mm]", bend, bend >= 1.0), ("裏に出る足の長さ（いちばん短いもの）[mm]", tail, tail >= 5.0), ("足の穴の間の壁 [mm]", wall, wall >= 1.0)]


def _dots(s, n, x, z, y=STAND_T, step=2.0, r=0.6, deep=0.6):
    """横に n 個並べた丸いくぼみ"""
    for i in range(n):
        s = s.cut(cq.Workplane("XZ").center(x + (i - (n - 1) / 2) * step, z).circle(r).extrude(deep + 0.1).translate((0, y + 0.1, 0)))
    return s


@functools.lru_cache(None)
def sensor_stand(fit=0.0):
    """位置センサーの台。49E を 6 個、前から直接はめ、足を裏へ出してはんだ付けする（基板は使わない）。前の面を下にして印刷"""
    y, l, back = STAND_Y, STAND_L, STAND_BOSS[1] + 6
    z0, z1 = HALL_H + STAND_V[0], HALL_H + STAND_V[1]
    s = box(-l, l, y, y + STAND_T, z0, z1).union(box(-l, l, y, y + STAND_LEG, RIB_H, z0 + 1)).union(box(-l, l, y, back, RIB_H, RIB_H + 2.4))
    s = s.cut(box(-l + 7, l - 7, y, y + STAND_T, RIB_H + 6, z0).edges("|Y").fillet(3))
    seat = hall_seat(fit)
    for k in range(HALL_N):
        s = s.cut(seat.translate((hall_x(k), y, HALL_H)))
        s = s.cut(cq.Workplane(cq.Plane((hall_x(k), y + STAND_T, z1 - 2.3), (-1, 0, 0), (0, 1, 0))).text(str(k + 1), 3.6, -0.5, kind="bold"))   # 裏の番号（1 が後ろ）
    for k in (0, HALL_N - 2):                                     # 裏の点は、足の番号（1 = 3V3、2 = GND、3 = 信号）
        for n, v in enumerate(PIN_V):
            s = _dots(s, n + 1, hall_x(k) + HALL_PITCH / 2, HALL_H + v, y + STAND_T)
    for sx in (-1, 1):
        x = l - WALL if sx > 0 else -l
        s = s.union(cq.Workplane("YZ").polyline([(y, RIB_H), (back, RIB_H), (back, RIB_H + 3), (y + STAND_LEG, RIB_H + 16), (y, RIB_H + 16)]).close().extrude(WALL).translate((x, 0, 0)))
        s = s.cut(cyl(1.7, 0, 20, sx * STAND_BOSS[0], STAND_BOSS[1]))
        s = s.cut(box(sx * (l - 3.8) - 1.7, sx * (l - 3.8) + 1.7, y, y + STAND_T, z0 - 5, z0 - 3))   # 線を結束バンドで留める穴
    return s.clean()


def sensor_test():
    """49E のはめ合いの試し片：きつめ（点 1 個）・標準（2 個）・ゆるめ（3 個）。前の面を下にして印刷"""
    s = box(-20, 20, 0, STAND_T, *STAND_V)
    for i, fit in enumerate(HALL_FITS):
        x = (i - 1) * HALL_PITCH
        s = _dots(s.cut(hall_seat(fit).translate((x, 0, 0))), i + 1, x, STAND_V[1] - 2.2)
    return s.clean()


def stopper():
    """x = 0 の端に付ける形。反対の端には 180° 回して付ける。シャーシだけを受け、ローラーには当たらない"""
    s = box(-8, STOP_FACE - SPONGE, -64.5, 64.5, 10, 20)
    s = s.union(box(-4, STOP_FACE - SPONGE, -36, 36, 1, 20))
    for y in (-1, 1):
        s = s.union(box(-8, 30, *sorted((y * 54.6, y * 64.5)), 10, 20))      # 上を下にして印刷する。耳も同じ高さにして、張り出しをなくす
        s = s.cut(cyl(1.7, 9, 21, STOP_HOLE[0], y * STOP_HOLE[1])).cut(cyl(3.2, 14, 21, STOP_HOLE[0], y * STOP_HOLE[1]))
    return s.clean()


def sponge():
    return box(STOP_FACE - SPONGE, STOP_FACE, -34, 34, 1, 18)


def guides():
    """メンバーの組み立てデータから：長いガイド 2 本と、半分のガイド 4 本（前の端・後ろの端）"""
    s = load("zentai")
    return {"full": s[2:4], "start": [s[4], s[6]], "end": [s[5], s[7]], "coil": s[8], "tee": min(s[9:15], key=lambda v: v.Center().x)}


PRINT = {"chassis": chassis, "spacer": spacer, "roller": roller, "tray": tray, "stopper": stopper, "sensor_stand": sensor_stand}


def at(shape, x=0.0, y=-Y0, z=-Z0):
    return shape.moved(cq.Location(cq.Vector(x, y, z)))


def add_fixed(asm, clear=False, sensors=True):
    rail, g = load("re-ru")[0], guides()
    grey, guide = cq.Color(0.78, 0.80, 0.83), cq.Color(0.55, 0.62, 0.70, 0.35 if clear else 1.0)
    phase = {"U": cq.Color(0.90, 0.49, 0.13), "V": cq.Color(0.95, 0.77, 0.06), "W": cq.Color(0.09, 0.63, 0.52)}
    k = 0
    for i in range(N_RAIL):
        asm.add(at(rail, f.RAIL * i), name=f"rail_{i + 1}", color=grey)
        for x in f.COIL_X:
            ph = "UVW"[k % 3]
            asm.add(at(g["coil"], f.RAIL * i + x - f.COIL_X[0]), name=f"bobbin_{k + 1}", color=cq.Color(0.30, 0.32, 0.36))
            w = cyl(f.COIL_R[1] - 0.3, *f.COIL_Z).cut(cyl(f.COIL_R[0] + 0.05, *f.COIL_Z))
            asm.add(w.translate((f.RAIL * i + x, 0, 0)), name=f"winding_{k + 1}_{ph}", color=phase[ph])
            k += 1
        for j, x in enumerate(f.FLOOR_X):
            for y in (-f.FLOOR_Y, f.FLOOR_Y):
                asm.add(cyl(f.R_DISC, -f.POCKET, -f.POCKET + MAG_T, f.RAIL * i + x, y), name=f"floor_mag_{i + 1}_{j + 1}_{'LR'[y < 0]}", color=RED)
    for n, s in enumerate(g["start"]):
        asm.add(at(s), name=f"guide_start_{n}", color=guide)
    for n, s in enumerate(g["end"]):
        asm.add(at(s, f.RAIL * (N_RAIL - 2)), name=f"guide_end_{n}", color=guide)
    for i in range(N_RAIL - 1):
        for n, s in enumerate(g["full"]):
            asm.add(at(s, f.RAIL * i), name=f"guide_{i + 1}_{n}", color=guide)
    for k in TEE if sensors else ():
        x = f.RAIL * (k // 3) + f.COIL_X[k % 3]
        asm.add(at(g["tee"], x - f.COIL_X[0]), name=f"tee_{k + 1}", color=cq.Color(0.93, 0.50, 0.20, 0.45 if clear else 1.0))
        asm.add(cq.Workplane("XZ").circle(f.R_DISC).extrude(TEE_STACK * MAG_T).translate((x, TEE_FACE + (TEE_STACK - 1) * MAG_T, TEE_Z)), name=f"tee_mag_{k + 1}", color=RED)
    for tag, turn in (("start", False), ("end", True)):
        for name, s, c in (("stopper", stopper(), cq.Color(0.85, 0.25, 0.12)), ("stopper_pad", sponge(), cq.Color(0.98, 0.72, 0.15))):
            asm.add(s.rotate((0, 0, 0), (0, 0, 1), 180).translate((LEN, 0, 0)) if turn else s, name=f"{name}_{tag}", color=c)


def add_cart(asm, x=LEN / 2, z=FLY, y=0.0, electronics=True, sensors=True, disc=0):
    """disc=0：角形の駆動磁石の台車。2 か 3：丸磁石だけのテスト用の台車（disc_cart.py）で、推進用の磁石を重ねる枚数"""
    p = lambda s, dx=0, dy=0, dz=0: s.translate((x + dx, y + dy, z + dz))
    up = f.DISC_LEV_UP[disc] if disc else f.LEV_UP
    n_spacer = round((f.LEV_POCKET - MAG_T - up) / f.SPACER)
    if disc:
        import disc_cart
        disc_cart.add_cart(asm, p, disc)
    else:
        asm.add(p(chassis()), name="cart_chassis", color=cq.Color(0.20, 0.42, 0.85))
        for i, dx in enumerate(f.DRV_X):
            l, w, t = f.DRV
            asm.add(p(box(-l / 2, l / 2, -w / 2, w / 2, 0, t), dx, 0, f.DRV_UP), name=f"magnet_drive_{i + 1}_{'NS'[i % 2]}", color=(RED, BLUE)[i % 2])   # 下の面の極。前の端が S（firmware の THETA_OFFSET の既定に合わせる）
    for i, dx in enumerate(f.LEV_X):
        for s in (-1, 1):
            asm.add(p(cyl(f.R_DISC, 0, MAG_T), dx, s * f.LEV_Y, up), name=f"lev_cart_{i + 1}_{'RL'[s > 0]}", color=RED)
            for k in range(n_spacer):
                asm.add(p(spacer(), dx, s * f.LEV_Y, up + MAG_T + k * f.SPACER), name=f"cart_spacer_{i + 1}_{'RL'[s > 0]}_{k + 1}", color=el.C_WHITE)
    for sx in (-1, 1):
        for sy in (-1, 1):
            asm.add(p(roller(), sx * ROLL_X, sy * ROLL_Y, -ROLL_T), name=f"roller_{'RF'[sx > 0]}{'RL'[sy > 0]}", color=cq.Color(0.95, 0.95, 0.90))
    if sensors:
        asm.add(p(sensor_stand()), name="cart_sensor_stand", color=el.C_WHITE)
        body, legs = hall_sensor()
        for k in range(HALL_N):                                   # 1 番（GPIO1）が後ろ
            asm.add(p(body, hall_x(k), STAND_Y, HALL_H), name=f"cart_sensor_hall_{k + 1}", color=el.C_IC)
            for n, leg in enumerate(legs):
                asm.add(p(leg, hall_x(k), STAND_Y, HALL_H), name=f"cart_sensor_leg_{k + 1}_{n + 1}", color=cq.Color(0.80, 0.80, 0.84))
    if electronics:
        top, dx = POST_H + TRAY[2], 0
        if disc:                                                  # 中央の押さえ板が、基板の台を兼ねる
            top, dx = disc_cart.COVER_Z + disc_cart.COVER_T, disc_cart.TRAY_DX
        else:
            asm.add(p(tray(), dz=POST_H), name="cart_tray_plate", color=el.C_WHITE)
        for name, wp, c in el.cart_electronics(top - 1).parts:
            if name != "tray":
                asm.add(p(wp, dx), name=f"cart_{name}", color=c)


def build(x=LEN / 2, z=FLY, y=0.0, clear=False, electronics=True, sensors=True, disc=0):
    asm = cq.Assembly(name="test_rail")
    add_fixed(asm, clear, sensors)
    add_cart(asm, x, z, y, electronics, sensors, disc)
    return asm


def weights():
    """部品の重さの見込み [g]：PLA は中まで詰めたとき（1.24 g/cm3）、磁石は 7.5 g/cm3"""
    cm3 = lambda s: s.val().Volume() / 1000
    w = {"シャーシ": cm3(chassis()) * 1.24, "ローラー 4": cm3(roller()) * 4 * 1.24, "基板の台": cm3(tray()) * 1.24, f"スペーサー {8 * N_SPACER}": cm3(spacer()) * 8 * N_SPACER * 1.24,
         "駆動磁石 4": f.DRV[0] * f.DRV[1] * f.DRV[2] / 1000 * 4 * 7.5, "浮上磁石 8": 3.1416 * f.R_DISC ** 2 * MAG_T / 1000 * 8 * 7.5,
         "S3・IMU・電池・配線（仮）": 35.0, "ねじ・接着剤（仮）": 8.0}
    return w


def sensor_weight():
    """後付けの位置センサー一式の重さ [g]：台、センサーと配線（仮）"""
    return sensor_stand().val().Volume() / 1000 * 1.24 + 4.0


def export_member():
    """メンバーの部品のうち、STL が要るもの。形も向きも変えない（T 字の部品は、磁石のくぼみが上のまま印刷できる）"""
    for name, s in (("guide_half_a", guides()["start"][0]), ("guide_half_b", guides()["start"][1]), ("sokutei_x7", load("sokutei")[0])):
        cq.exporters.export(cq.Workplane(s), os.path.join(OUT, f"{name}.stl"), tolerance=0.03, angularTolerance=0.15)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    os.makedirs(OUT, exist_ok=True)
    for name, make in PRINT.items():
        s = make()
        assert s.val().isValid() and s.solids().size() == 1, f"{name}: solid {s.solids().size()}"
        b = s.val().BoundingBox()
        for ext in ("stl", "step"):
            cq.exporters.export(s, os.path.join(OUT, f"{name}.{ext}"), tolerance=0.05)
        print(f"{name}: {b.xlen:.1f} × {b.ylen:.1f} × {b.zlen:.1f} mm、{s.val().Volume() / 1000:.1f} cm3")
    export_member()
    w = weights()
    print("重さの見込み：" + "、".join(f"{k} {v:.0f} g" for k, v in w.items()) + f"。合計 {sum(w.values()):.0f} g（位置センサーを付けると ＋{sensor_weight():.0f} g）")
    build().save(os.path.join(OUT, "test_rail.step"))
