"""最初の試験用レールのモデル（メンバーの CAD ＋ 足した部品。docs/decisions/008）

単位 mm。x がレールに沿った向き（+x が前）で、1 枚目のレールの端が x = 0（firmware/s3 の位置と同じ）。
y はコイルの中心線が 0、z はレールの上面が 0。
- メンバーの部品は、parts/ の STEP をそのまま読む（Git には入っていない。README を参照）
- ここで作る部品：台車のシャーシ、スペーサー、皿ねじ用のローラー、基板の台、両端のストッパー、位置センサーの台（後付け。docs/decisions/009）
- 磁石の位置と引っ込める量は forces.py で決めた値を使う

使い方：python test_rail_model.py    → out/ に印刷用の STL・STEP と、組み立てた STEP
"""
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
HALL_N, HALL_PITCH = 6, 12.7           # 個数と間隔。ユニバーサル基板の穴 5 つ分で、磁石の間隔 76 mm のほぼ 1/6
HALL_GAP = 15.0                        # 磁石 1 枚の面からセンサーの中の感じる所まで
HALL_H = TEE_Z - FLY                   # 台車の下面からの高さ
HALL_BODY, HALL_IN = (4.1, 1.6, 3.0), 0.4   # センサーの樹脂の部分（前後×厚さ×高さ）と、表面から感じる所まで【仮。49E】
HALL_PCB = (71.1, 15.2, 1.6)           # ユニバーサル基板（28 × 6 穴に切る）
STAND_T, STAND_BOSS = 1.6, (28.0, -30.0)
STAND_Y = TEE_FACE + HALL_GAP - HALL_IN + HALL_BODY[1] + HALL_PCB[2]   # 台の板の、基板が当たる面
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


def sensor_stand():
    """位置センサーの基板を立てる台。基板は結束バンド 2 本で留める（磁石のそばなので、鉄のねじを使わない）。基板の当たる面を下にして印刷"""
    y, l, back = STAND_Y, HALL_PCB[0] / 2 + 0.5, STAND_BOSS[1] + 6
    low = HALL_H - HALL_PCB[1] / 2                                # 基板の下の縁
    s = box(-l, l, y, y + STAND_T, RIB_H, HALL_H + HALL_PCB[1] / 2).union(box(-l, l, y, back, RIB_H, RIB_H + 2.4))
    s = s.cut(box(-l + 7, l - 7, y, y + STAND_T, RIB_H + 6, low - 3).edges("|Y").fillet(3))
    for sx in (-1, 1):
        x = sx * (l - STAND_T) if sx > 0 else -l
        s = s.union(cq.Workplane("YZ").polyline([(y, RIB_H), (back, RIB_H), (back, RIB_H + 3), (y + STAND_T, RIB_H + 16), (y, RIB_H + 16)]).close().extrude(STAND_T).translate((x, 0, 0)))
        s = s.cut(cyl(1.7, 0, 20, sx * STAND_BOSS[0], STAND_BOSS[1]))
        s = s.cut(box(sx * (l - 3.8) - 1.7, sx * (l - 3.8) + 1.7, y, y + STAND_T, low - 2.4, low - 0.4))   # 結束バンドを通す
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
        l, d, t = HALL_PCB
        asm.add(p(sensor_stand()), name="cart_sensor_stand", color=el.C_WHITE)
        asm.add(p(box(-l / 2, l / 2, STAND_Y - t, STAND_Y, HALL_H - d / 2, HALL_H + d / 2)), name="cart_sensor_pcb", color=el.C_PCB)
        w, t2, h = HALL_BODY
        for k in range(HALL_N):                                   # 1 番（GPIO1）が後ろ
            hx = (k - (HALL_N - 1) / 2) * HALL_PITCH
            asm.add(p(box(hx - w / 2, hx + w / 2, STAND_Y - t - t2, STAND_Y - t, HALL_H - h / 2, HALL_H + h / 2)), name=f"cart_sensor_hall_{k + 1}", color=el.C_IC)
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
    """後付けの位置センサー一式の重さ [g]：台、基板（ガラスエポキシ 1.85 g/cm3）、センサーと配線（仮）"""
    return sensor_stand().val().Volume() / 1000 * 1.24 + HALL_PCB[0] * HALL_PCB[1] * HALL_PCB[2] / 1000 * 1.85 + 4.0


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
    for name, s in (("guide_half_a", guides()["start"][0]), ("guide_half_b", guides()["start"][1])):
        cq.exporters.export(cq.Workplane(s), os.path.join(OUT, f"{name}.stl"), tolerance=0.05)
    w = weights()
    print("重さの見込み：" + "、".join(f"{k} {v:.0f} g" for k, v in w.items()) + f"。合計 {sum(w.values()):.0f} g（位置センサーを付けると ＋{sensor_weight():.0f} g）")
    build().save(os.path.join(OUT, "test_rail.step"))
