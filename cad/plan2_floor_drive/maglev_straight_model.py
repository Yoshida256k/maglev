"""直線のレールのモデル（第二案：床下駆動。最初の試験用、docs/decisions/005）

単位 mm。x がレールに沿った向き（+x が前）で、コイルの列の始まりが x = 0。y は横（+y が円のコースの中心側に当たる）、
床面（カバー上面）が z = 0。断面の寸法・台車・コイルは maglev_floor_drive_model.py と同じもの（build_fixed と add_cart を
直線の座標で呼ぶ）。違いは、まっすぐなことと、両端にストッパーがあること。

レールの長さ・ストッパーの位置・基板の配置と大きさは【仮】。
"""
import math
import cadquery as cq
import maglev_floor_drive_model as c
import electronics as el
from shapes import StraightTrack

G = StraightTrack(c.R_C)


def deg(x):
    """x [mm] を、コースの式で使う角度に直す"""
    return math.degrees(x / c.R_C)


RAIL_LEN = 600.0                      # コイルの列の長さ（firmware/s3 の L_RAIL_MM）。12 個 = 2 区間
N_SEC = 2
STOP_FACE = 25.0                      # コイルの列の端から、ストッパーの面（スポンジ）まで
STOP_PAD, STOP_T = 10.0, 15.0         # スポンジと、受けの板の厚さ
X0, X1 = -(STOP_FACE + STOP_PAD + STOP_T), RAIL_LEN + STOP_FACE + STOP_PAD + STOP_T   # レールの端
STOP_H = 42.0
CART_X = 330.0                        # 図に描く台車の中心
Y_FRONT = c.R_C - c.R_BASE_OUT        # 土台の手前の端
Z = c.TABLE_Z


def add_stoppers(asm):
    y0, y1 = c.R_C - c.R_OUT_FACE, c.R_C - c.R_IN_FACE      # 壁の間
    w, yc = y1 - y0 - 1.0, (y0 + y1) / 2
    box = lambda x, t, h: cq.Workplane("XY").box(t, w, h, centered=(True, True, False)).translate((x, yc, 0))
    for tag, face, d in (("start", -STOP_FACE, -1), ("end", RAIL_LEN + STOP_FACE, 1)):
        asm.add(box(face + d * STOP_PAD / 2, STOP_PAD, STOP_H - 4), name=f"stopper_pad_{tag}", color=cq.Color(0.98, 0.72, 0.15))
        asm.add(box(face + d * (STOP_PAD + STOP_T / 2), STOP_T, STOP_H), name=f"stopper_{tag}", color=cq.Color(0.85, 0.25, 0.12))


def add_electronics(asm):
    """基板と電源をレールの手前に、電気の流れの順（左から右）に並べる。名札用の点を返す"""
    pos = {"power": (95, -205), "inverter": (285, -210), "relay": (450, -210), "protect": (190, -335), "control": (365, -345)}
    at = el.low_voltage_set(asm, pos, Z, N_SEC)
    for name, kit, p in (("fuse", el.fuse_box(), (-330, -330)), ("slidac", el.slidac(), (-200, -290)),
                         ("transformer", el.transformer(), (-65, -205)), ("estop", el.estop(), (540, -375)),
                         ("tablet", el.tablet(), (690, -300))):
        at[name] = el.put(asm, kit, *p, Z)
    w = Z + 3
    SL, TR, FU, P, C, R = (at[n] for n in ("slidac", "transformer", "fuse", "power", "control", "relay"))
    el.wire(asm, "ac_plug", [(-440, -330, w), (-365, -330, w), FU("in")], "AC", 3)
    el.wire(asm, "ac_f1", [FU("out"), (-290, -330, w), (-290, -400, w), (SL("in")[0], -400, w), SL("in")], "AC", 2.5)
    el.wire(asm, "ac_slidac", [SL("out"), (SL("out")[0], -400, w), (TR("pri")[0], -400, w), (TR("pri")[0], -270, w), TR("pri")], "AC", 2.5)
    el.wire(asm, "ac_sec", [TR("sec"), (TR("sec")[0], -130, w), (12, -130, w), (12, -275, w), (P("ac1")[0], -275, w), P("ac1")], "AC", 2.5)
    e, s = at["estop"]("out"), C("es1")
    el.wire(asm, "estop", [e, (e[0], -325, w), (470, -325, w), (470, -405, w), (s[0], -405, w), s], "SIG", 1.8)
    for i in range(N_SEC):                # リレー → 区間の中継端子
        x = RAIL_LEN / N_SEC * (i + 0.5)
        for name, wp, col in el.section_terminal().parts:
            asm.add(wp.translate((x, Y_FRONT + 8, c.COIL_Z0)), name=f"section_terminal_{i + 1:02d}", color=col)
        for j, ph in enumerate("UVW"):
            a = R(f"s{i + 1}_{j + 1}")
            y, dx = -140 + 8 * j + 24 * i, (j - 1) * 7
            el.wire(asm, f"section_{i + 1}_{ph}", [a, (a[0], y, w), (x + dx, y, w), (x + dx, Y_FRONT - 4, w),
                                                   (x + dx, Y_FRONT - 4, c.COIL_Z0 + 6), (x + dx, Y_FRONT + 4, c.COIL_Z0 + 6)], ph, 1.5)
    at["section"] = lambda i=0: (RAIL_LEN / N_SEC * (i + 0.5), Y_FRONT + 8, c.COIL_Z0 + 11)
    return at


asm_points = {}


def build(see_through=False, electronics=True, cart_x=CART_X, body=True):
    asm = cq.Assembly(name="maglev_straight")
    c.build_fixed(asm, deg(X0), deg(X1), lit_center=deg(cart_x), see_through=see_through, g=G,
                  coils=(0, deg(RAIL_LEN)), lev=(deg(-STOP_FACE), deg(RAIL_LEN + STOP_FACE)))
    add_stoppers(asm)
    c.add_cart(asm, G, deg(cart_x), body)
    if electronics:
        asm_points.update(add_electronics(asm))
    return asm


if __name__ == "__main__":
    import sys
    out = sys.argv[1] if len(sys.argv) > 1 else "maglev_straight.step"
    build().save(out)
    print("saved", out)
    print(f"rail x = {X0:.0f} to {X1:.0f}, coils 0 to {RAIL_LEN:.0f}, stopper faces {-STOP_FACE:.0f} / {RAIL_LEN + STOP_FACE:.0f}")
