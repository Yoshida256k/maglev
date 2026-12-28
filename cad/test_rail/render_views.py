"""試験用レールの図（PNG）を描く。図の名前を並べると、その図だけを描く（約 30 秒）"""
import os
import sys
import cadquery as cq
import test_rail_model as m
import forces as f
import disc_cart as dc
os.chdir(os.path.join(m.HERE, "images"))
from render import actors, render

L, H, W = m.LEN, m.FLY, m.CART_W / 2


def t_overall():
    a = m.build(x=330, sensors=False, disc=2)          # 最初の試験は、丸磁石だけの台車で、位置センサーなしで行う
    render(actors(a, 0.01), (140, -760, 560), (343, 20, 0), "t_overall.png", [("最初の試験用レール（メンバーの CAD ＋ 台車のシャーシとストッパー）", 30, 1050, 28)], labels=[
        ("ストッパー（新）", (0, -40, 18), (90, -230)), ("コイル 9 個（レール 3 枚・687 mm）", (570, -20, 0), (40, -330)), ("ガイド", (150, 60, 10), (-30, 130)),
        ("床の丸磁石（上向きが N）", (618, 47.5, 0), (-330, 190)), ("台車のシャーシ（同じ形の半分を 2 個）", (415, -40, H + 5), (60, -230)), ("ストッパー（新）", (687, 40, 18), (0, 130)),
        ("押さえ板の下に、推進用の丸磁石 48 個", (330 - 85.5, 0, H + 11), (-60, 330)), ("電池・S3・IMU", (338, 0, H + 14), (60, 330))], label_size=22)


def t_cart_top():
    a = cq.Assembly(name="cart")
    m.add_cart(a, 0, 0, 0, False, False)
    render(actors(a, 0.01), (150, -270, 250), (0, 0, 0), "t_cart_top.png", [("台車を上から（基板の台を外したところ）", 30, 1050, 28)], labels=[
        ("前", (114, 0, 4), (110, 40)), ("下の面の極：前から S N S N", (f.DRV_X[0], 0, 10), (-80, 260)), ("駆動磁石 30 × 20 × 10、57 mm 間隔", (f.DRV_X[2], 0, 10), (120, 300)),
        ("浮上磁石の穴（下から入れる）", (f.LEV_X[2], -f.LEV_Y, m.BOSS_H), (150, -170)), ("基板の台を留める柱", (m.POST[2][0], m.POST[2][1], m.POST_H), (-190, -330)),
        ("ローラーの軸（樹脂か真ちゅうの M3）", (-m.ROLL_X, -m.ROLL_Y, 5), (100, -250))], label_size=22)


def t_cart_bottom():
    a = cq.Assembly(name="cart")
    m.add_cart(a, 0, 0, 0, False, False)
    render(actors(a, 0.01), (110, -240, -290), (0, 0, 0), "t_cart_bottom.png", [("台車を下から", 30, 1050, 28)], labels=[
        ("浮上磁石 8 個（下向きが N）", (f.LEV_X[0], -f.LEV_Y, f.LEV_UP), (-40, 190)), ("ローラー（皿ねじの頭を出さない）", (m.ROLL_X, m.ROLL_Y, -2), (-90, 250)),
        ("この裏に駆動磁石（厚さ 0.6 mm の底）", (f.DRV_X[2], 0, 0), (-30, -330))], label_size=22)


def t_sensor():
    x, z = L / 2, H + m.HALL_H
    a = m.build(x=x)
    hx = lambda k: x + (k - (m.HALL_N - 1) / 2) * m.HALL_PITCH
    render(actors(a, 0.01), (x - 190, 175, 235), (x + 2, -22, 56), "t_sensor.png", [("位置センサー（後付け）：台車の右側の 6 個で、T 字の部品の磁石を読む", 30, 1050, 28)], labels=[
        ("T 字の部品（メンバーの CAD。丸磁石 2 枚）", (m.LEN / 2 - 76, m.TEE_FACE, 30), (-60, -230)), ("磁石は全部同じ向き", (m.LEN / 2 + 76, m.TEE_FACE, m.TEE_Z), (-170, 60)),
        ("ホールセンサー 6 個（T 字の側に付ける）", (hx(1), m.STAND_Y - 2, z + 7), (60, 190)), ("センサーの台（印刷。結束バンドで基板を留める）", (x - 20, m.STAND_Y + 1.6, H + 12), (-330, -270)),
        ("台車のシャーシ", (x + 60, 40, H + 5), (60, -170))], label_size=22)


def t_sensor_dims():
    from jp_font import mpl_family
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle
    plt.rcParams["font.family"] = mpl_family()
    fig, (ax, bx) = plt.subplots(1, 2, figsize=(15, 5.2), width_ratios=[2.6, 1], layout="constrained")
    rect = lambda q, x0, x1, y0, y1, c, **k: q.add_patch(Rectangle((x0, y0), x1 - x0, y1 - y0, fc=c, ec="k", lw=0.8, **k))
    def dim(q, p0, p1, t, off=(0, 0), ha="center"):
        q.annotate("", p0, p1, arrowprops=dict(arrowstyle="<->", lw=1.0, color="#b00020"))
        q.text((p0[0] + p1[0]) / 2 + off[0], (p0[1] + p1[1]) / 2 + off[1], t, fontsize=10.5, color="#b00020", ha=ha, va="center")
    face = m.TEE_FACE + (m.TEE_STACK - 1) * m.MAG_T                # 重ねた磁石の面
    # 左：上から見た所（台車の中央が、真ん中のコイルの上にあるとき）
    for k in (-1, 0, 1):
        rect(ax, 76 * k - 10, 76 * k + 10, m.TEE_FACE - 5, m.TEE_FACE, "#ee8033")
        rect(ax, 76 * k - f.R_DISC, 76 * k + f.R_DISC, m.TEE_FACE - m.MAG_T, face, "#d32f2f")
        ax.text(76 * k, m.TEE_FACE - 8.5, "T 字の部品", ha="center", fontsize=10)
    l, d, t = m.HALL_PCB
    rect(ax, -l / 2, l / 2, m.STAND_Y - t, m.STAND_Y, "#1a6b3d"); rect(ax, -l / 2 - .5, l / 2 + .5, m.STAND_Y, m.STAND_Y + m.STAND_T, "#e8e8ea")
    xs = [(k - (m.HALL_N - 1) / 2) * m.HALL_PITCH for k in range(m.HALL_N)]
    for k, x in enumerate(xs):
        rect(ax, x - 2, x + 2, m.STAND_Y - t - m.HALL_BODY[1], m.STAND_Y - t, "#222")
        ax.text(x, m.STAND_Y + 4.2, f"{k + 1} 番\nGPIO{(1, 2, 4, 5, 6, 7)[k]}", ha="center", va="bottom", fontsize=10)
    el = m.TEE_FACE + m.HALL_GAP
    ax.plot([-46, 46], [el, el], color="#b00020", lw=0.6, ls=":")
    dim(ax, (-43, face), (-43, el), f"{el - face:.1f}（10〜20 で動く）", (-2, 0), "right")
    dim(ax, (xs[4], el - 3.4), (xs[5], el - 3.4), f"{m.HALL_PITCH}（穴 5 つ分）", (0, -2.2))
    dim(ax, (0, m.TEE_FACE - 13), (76, m.TEE_FACE - 13), "76（磁石の間隔）", (0, -2.2))
    ax.annotate("前（進む向き）", (104, -22), (74, -22), fontsize=11, va="center", arrowprops=dict(arrowstyle="->", lw=1.5))
    ax.set_xlim(-94, 106); ax.set_ylim(-73, -20); ax.set_title("上から見た図：6 個を、磁石の間隔の中に等間隔に並べる")
    # 右：前から見た所
    rect(bx, m.TEE_FACE - 5, m.TEE_FACE, 10, 60, "#ee8033"); rect(bx, m.TEE_FACE - m.MAG_T, face, m.TEE_Z - f.R_DISC, m.TEE_Z + f.R_DISC, "#d32f2f")
    rect(bx, -64.5, -54.5, -17.5, 10, "#8fa3b8"); rect(bx, -59.5, 0, -17.5, 0, "#c9ced6", zorder=0)
    rect(bx, -m.CART_W / 2, 0, H, H + m.SKIN, "#3b74dd"); rect(bx, m.STAND_BOSS[1] - 3.6, m.STAND_BOSS[1] + 3.6, H, H + m.RIB_H, "#3b74dd")
    rect(bx, m.STAND_Y, m.STAND_Y + m.STAND_T, H + m.RIB_H, H + m.HALL_H + d / 2, "#e8e8ea"); rect(bx, m.STAND_Y, m.STAND_BOSS[1] + 6, H + m.RIB_H, H + m.RIB_H + 2.4, "#e8e8ea")
    rect(bx, m.STAND_Y - t, m.STAND_Y, H + m.HALL_H - d / 2, H + m.HALL_H + d / 2, "#1a6b3d"); rect(bx, m.STAND_Y - t - m.HALL_BODY[1], m.STAND_Y - t, H + m.HALL_H - 1.5, H + m.HALL_H + 1.5, "#222")
    bx.plot([-62, -20], [m.TEE_Z] * 2, color="#b00020", lw=0.6, ls=":")
    dim(bx, (-22, 0), (-22, m.TEE_Z), f"レールの\n面から {m.TEE_Z:.0f}", (1.2, 6), "left")
    for s, xy, to in (("磁石", (-55.6, 46), (-68, 34)), ("センサー", (m.STAND_Y - t - 1, H + m.HALL_H - 1.5), (-46.3, 37)), ("ガイド", (-60, 5), (-70, 16)), ("台車", (-12, H + 1), (-14, 9))):
        bx.annotate(s, xy, to, fontsize=10.5, ha="center", arrowprops=dict(arrowstyle="-", lw=0.8))
    bx.set_xlim(-74, -4); bx.set_ylim(-19, 63); bx.set_title("前から見た図（台車の右側）")
    for q in (ax, bx):
        q.set_aspect("equal"); q.set_xticks([]); q.set_yticks([])
        for v in q.spines.values():
            v.set_visible(False)
    plt.savefig("t_sensor_dims.png", dpi=130, bbox_inches="tight"); print("wrote t_sensor_dims.png")


def t_section():
    from jp_font import mpl_family
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle
    plt.rcParams["font.family"] = mpl_family()
    fig, ax = plt.subplots(figsize=(13, 5.6))
    # 断面は STEP とモデルを実際に切って描く（x = 浮上磁石と駆動磁石の両方にかかる所）
    asm, cx = m.build(x=L / 2), L / 2 + 72 - 0.5
    col = {"rail": "#c9ced6", "guide": "#8fa3b8", "bobbin": "#4a5058", "winding": "#e67e22", "floor": "#d32f2f", "lev": "#d32f2f", "magnet": "#2b3fa8", "cart_chassis": "#3b74dd",
           "cart_spacer": "#f4f4f4", "cart_tray": "#dddddd"}
    for ch in asm.children:
        s = ch.obj.val() if hasattr(ch.obj, "val") else ch.obj
        b, c = s.BoundingBox(), next((v for k, v in col.items() if ch.name.startswith(k)), None)
        if not c or not b.xmin < cx < b.xmax:
            continue
        cut = s.intersect(cq.Workplane("XY").box(0.02, 200, 100).translate((cx, 0, 0)).val())
        for face in cut.Faces():
            if abs(face.normalAt().x) > 0.99 and face.Center().x > cx:
                for w, fc in [(face.outerWire(), c)] + [(w, "white") for w in face.innerWires()]:
                    p = [w.positionAt(i / 3000).toTuple() for i in range(3000)]
                    ax.fill([q[1] for q in p], [q[2] for q in p], fc=fc, ec="k", lw=0.5)
    for s in (-1, 1):                    # ローラーは前後の端にあるものを重ねる
        y = s * m.ROLL_Y
        ax.add_patch(Rectangle((y - m.ROLL_R, H - 2), 2 * m.ROLL_R, 2, fc="#fff3c4", ec="k", lw=0.8, zorder=5))
    ax.annotate("ローラー（前後の端）", (m.ROLL_Y + 3, H - 1), (72, -8), fontsize=9, arrowprops=dict(arrowstyle="-", lw=0.8))
    for t, xy, to in (("浮上磁石（N↓）", (-f.LEV_Y, H + f.LEV_UP + 1), (-88, 22)), ("スペーサー（枚数で浮く力を合わせる）", (-f.LEV_Y, H + f.LEV_POCKET - 0.8), (-60, 27)), ("床の磁石（N↑）", (-f.FLOOR_Y, -1.5), (-92, -10)),
                      ("駆動磁石", (0, H + 6), (14, 25)), ("巻線（70 回）", (30, -5), (26, -23)), ("ガイドの縁：これより上がらない（5 mm）", (57, 7), (44, 21)),
                      ("コイルの巻き枠", (-27, -1), (-40, -23))):
        ax.annotate(t, xy, to, fontsize=9, arrowprops=dict(arrowstyle="-", lw=0.8), zorder=9)
    def dim(y, z0, z1, t):
        ax.annotate("", (y, z0), (y, z1), arrowprops=dict(arrowstyle="<->", lw=0.9), zorder=9)
        ax.text(y + 1, (z0 + z1) / 2, t, fontsize=8, va="center", zorder=9)
    dim(16, 0, H, "浮く高さ 3.5（2〜5）")
    dim(-14, f.COIL_Z[1], H + f.DRV_UP, "磁石〜巻線 6.1")
    ax.axhline(0, lw=0.4, color="#888", ls="--")
    ax.set_xlim(-98, 98); ax.set_ylim(-27, 32); ax.set_aspect("equal")
    ax.set_xlabel("横 y [mm]"); ax.set_ylabel("高さ z [mm]（レールの上面 = 0）"); ax.set_title("試験用レールの断面（前から 2 番目の浮上磁石の所）")
    plt.tight_layout(); plt.savefig("t_section.png", dpi=140); print("wrote t_section.png")


def _disc(skip=()):
    a, b = cq.Assembly(name="cart"), cq.Assembly(name="cart")
    m.add_cart(a, 0, 0, 0, not skip, False, 2)
    for ch in a.children:
        if not ch.name.startswith(skip or "-"):
            b.add(ch.obj, name=ch.name, color=ch.color)
    return b


def t_disc_cart():
    top = dc.COVER_Z + dc.COVER_T
    render(actors(_disc(), 0.01), (190, -290, 230), (0, 0, 0), "t_disc_cart.png", [("丸磁石だけのテスト用の台車（組み立てたところ）", 30, 1050, 28)], labels=[
        ("前", (114, 0, 4), (90, 40)), ("端の押さえ板", (90, 10, top), (60, 210)), ("中央の押さえ板（基板の台を兼ねる）", (45, 12, top), (-60, 330)),
        ("合わせ目：同じ形の半分を 2 個", (0, -W, 4), (-330, -130)), ("浮上磁石の穴（下から入れる）", (72, -f.LEV_Y, 19), (120, -190)), ("電池・S3・IMU", (-22, 0, top + 7), (-330, 230))], label_size=22)


def t_disc_open():
    render(actors(_disc(("cart_cover", "cart_screw", "cart_riser_3", "cart_riser_4")), 0.01), (120, -190, 260), (10, 0, 0), "t_disc_open.png", [("押さえ板を外したところ（前の 2 極は、かさ上げの円板も外してある）", 30, 1050, 28)], labels=[
        ("下の面が S（全部そろえる）", (f.DRV_X[3], 14, 6), (60, 250)), ("下の面が N", (f.DRV_X[2], 14, 6), (-20, 330)), ("かさ上げの円板（2 枚重ねのとき）", (f.DRV_X[1], 14, 8), (-330, 300)),
        ("ツメ", (f.DRV_X[2] + 15, -14.5, 9), (150, -330)), ("押さえ板を留める柱", (49.5, 0, 9), (260, -250)), ("位置決めの凸と凹", (0, -8, 8), (-300, -300))], label_size=22)


def t_disc_bottom():
    render(actors(_disc(), 0.01), (110, -240, -290), (0, 0, 0), "t_disc_bottom.png", [("丸磁石だけのテスト用の台車（下から）", 30, 1050, 28)], labels=[
        ("前", (114, 0, 0), (40, 170)), ("浮上磁石：下の面が N", (96, -f.LEV_Y, 7), (120, -190)), ("推進用の磁石を押し出す穴", (f.DRV_X[1] - 7, 0, 0), (-300, 300)), ("ローラー", (-m.ROLL_X, -m.ROLL_Y, -1), (60, -230))], label_size=22)


def t_disc_section():
    """推進用の磁石の列を、前後に切った断面。寸法つき"""
    from jp_font import mpl_family
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.family"] = mpl_family()
    a = cq.Assembly(name="cart")
    m.add_cart(a, 0, 0, 0, False, False, 2)
    col = {"cart_chassis_front": "#3b74dd", "cart_chassis_rear": "#7aa5ee", "cart_cover": "#e6e2d3", "cart_riser": "#bfc4cb", "cart_screw": "#c9a94a", "magnet": None}
    fig, ax = plt.subplots(figsize=(13, 4.6))
    knife = cq.Workplane("XY").box(120, 0.02, 60).translate((57, 14.5, 0)).val()
    for ch in a.children:
        key = next((k for k in col if ch.name.startswith(k)), None)
        s = ch.obj.val() if hasattr(ch.obj, "val") else ch.obj
        b = s.BoundingBox()
        if not key or not b.ymin < 14.5 < b.ymax or b.xmax < -3:
            continue
        for face in s.intersect(knife).Faces():
            if abs(face.normalAt().y) > 0.99 and face.Center().y > 14.5:
                for w, fc in [(face.outerWire(), col[key] or ("#d32f2f" if "_N_" in ch.name else "#2b3fa8"))] + [(w, "white") for w in face.innerWires()]:
                    p = [w.positionAt(i / 1500).toTuple() for i in range(1500)]
                    ax.fill([q[0] for q in p], [q[2] for q in p], fc=fc, ec="k", lw=0.5)
    x = f.DRV_X[2]
    for t, xy, to in (("磁石 2 枚（下の面が N）", (x + 7, 3), (12, -5.5)), ("磁石 2 枚（下の面が S）", (f.DRV_X[3] + 7, 3), (78, -5.5)), ("かさ上げの円板", (x - 7, 6.6), (6, 16.5)), ("ツメ", (x + 14.4, 8.8), (44, 16.5)),
                      ("押さえ板", (x - 2, 10.4), (24, 16.5)), ("押さえ板を留める柱", (64.5, 5), (57, 16.5)), ("合わせ目", (0, 5), (-3, 16.5)), ("底の板 0.6 mm", (x - 9, 0.3), (-3, -5.5))):
        ax.annotate(t, xy, to, fontsize=9, arrowprops=dict(arrowstyle="-", lw=0.8), zorder=9)
    ax.set_xlim(-6, 118); ax.set_ylim(-8, 19); ax.set_aspect("equal")
    ax.set_xlabel("台車の真ん中から前へ x [mm]"); ax.set_ylabel("台車の下面から z [mm]"); ax.set_title("テスト用の台車の断面（横に 14.5 mm ずれた、推進用の磁石の列。前の半分）")
    plt.tight_layout(); plt.savefig("t_disc_section.png", dpi=140); print("wrote t_disc_section.png")


def t_magnet_test():
    """丸磁石の強さを、筒の中で浮かせて測るときの図"""
    from jp_font import mpl_family
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle
    plt.rcParams["font.family"] = mpl_family()
    fig, ax = plt.subplots(figsize=(9, 7.2))
    box = lambda x0, x1, y0, y1, c, **k: ax.add_patch(Rectangle((x0, y0), x1 - x0, y1 - y0, fc=c, ec=k.pop("ec", "k"), lw=k.pop("lw", 0.8), **k))
    r, t, g = f.R_DISC, f.FLOAT_N * f.DISC_T, f.float_gap(f.BR_LOW)
    box(-60, 78, -8, 0, "#d9b98a"); ax.text(-57, -4, "木の机（鉄の机は使わない）", va="center", fontsize=11)
    box(-r - .6, r + .6, 0, 100, "#cfe6f5", alpha=0.45, ec="#5a8fb0", lw=1.5)
    for y0, up in ((0, True), (t + g, False)):
        for k in range(f.FLOAT_N):
            box(-r, r, y0 + k * f.DISC_T, y0 + (k + 1) * f.DISC_T, "#d32f2f", zorder=3)
        ax.annotate("", (-r - 6, y0 + (t + 3 if up else -3)), (-r - 6, y0 + (0 if up else t)), arrowprops=dict(arrowstyle="-|>", lw=2, color="#d32f2f"))
        ax.text(-r - 9, y0 + t / 2, f"{f.FLOAT_N} 枚重ね（N が{'上' if up else '下'}）", ha="right", va="center", fontsize=12)
    ax.annotate("", (0, t), (0, t + g), arrowprops=dict(arrowstyle="<->", lw=1.6, color="#b00020"), zorder=4)
    ax.text(13, t + g / 2 + 9, "このすき間を読む\n（向かい合う面の間）", color="#b00020", fontsize=12.5, va="center")
    ax.plot([1, 12.5], [t + g / 2 + 3, t + g / 2 + 8], color="#b00020", lw=0.8)
    box(44, 54, 0, 100, "#fff6cf")
    for mm in range(101):
        ax.plot([44, 44 + (5 if mm % 10 == 0 else 3.5 if mm % 5 == 0 else 2)], [mm, mm], color="k", lw=0.5)
    for cm in range(0, 11, 2):
        ax.text(52.6, cm * 10 + (1.5 if cm == 0 else -1.5 if cm == 10 else 0), str(cm), fontsize=8, ha="right", va="center")
    ax.text(56.5, 88, "定規", fontsize=12)
    ax.annotate("透明なシートを巻いた筒\n（長さ 10 cm 以上）", (-r - .6, 90), (-57, 92), fontsize=12, va="center", arrowprops=dict(arrowstyle="-", lw=0.8))
    ax.set_xlim(-62, 80); ax.set_ylim(-9, 104); ax.set_aspect("equal"); ax.axis("off")
    ax.set_title("磁石の強さを測る：反発で浮かせて、すき間を読む", fontsize=14)
    plt.tight_layout(); plt.savefig("t_magnet_test.png", dpi=110); print("wrote t_magnet_test.png")


def t_disc_print():
    """印刷を頼むときの図：印刷する向きに並べた部品"""
    a, x = cq.Assembly(name="print"), 0
    at = {"1_test_piece": (-150, 70), "2_chassis_half": (-55, 0), "3_cover_mid": (75, 45), "4_cover_end": (50, -15), "5_riser": (95, -8), "6_pusher": (125, -8), "7_roller": (-150, 15), "8_spacer": (-150, -15), "9_stopper": (165, 10), "10_sensor_stand": (45, -88)}
    for name, (make, n, turn) in {**dc.PRINT, **dc.REUSE}.items():
        s = dc.on_bed(make(), turn)
        a.add(s.rotate((0, 0, 0), (0, 0, 1), 0).translate((*at[name], 0)), name=name, color=cq.Color(0.42, 0.62, 0.90) if name in dc.PRINT else cq.Color(0.80, 0.82, 0.86))
    lab = [("1 試し片（最初に 1 個）", "1_test_piece", (-100, 170)), ("2 シャーシの半分 ×2", "2_chassis_half", (-60, 330)), ("3 中央の押さえ板 ×1", "3_cover_mid", (-40, 180)), ("4 端の押さえ板 ×2", "4_cover_end", (0, -88)),
           ("5 かさ上げの円板 ×27", "5_riser", (130, -140)), ("6 押し込み棒 ×1", "6_pusher", (90, -260)), ("7 ローラー ×4", "7_roller", (-90, 90)), ("8 スペーサー ×40", "8_spacer", (-60, -160)), ("9 ストッパー ×2", "9_stopper", (-60, 270)), ("10 センサーの台 ×1（急がない）", "10_sensor_stand", (-290, -60))]
    render(actors(a, 0.01), (5, -400, 400), (5, 15, 0), "t_disc_print.png", [("印刷する部品と向き（この向きのまま、サポートなし）", 30, 1050, 28)], labels=[(t, (*at[k], 6), d) for t, k, d in lab], label_size=22)


ALL = [t_overall, t_cart_top, t_cart_bottom, t_section, t_sensor, t_sensor_dims, t_disc_cart, t_disc_open, t_disc_bottom, t_disc_section, t_disc_print, t_magnet_test]
if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    for fn in ALL:
        if not sys.argv[1:] or fn.__name__ in sys.argv[1:]:
            fn()
