"""試験用レールの図（PNG）を描く。図の名前を並べると、その図だけを描く（約 30 秒）"""
import os
import sys
import cadquery as cq
import test_rail_model as m
import forces as f
os.chdir(m.HERE)
from render import actors, render

L, H = m.LEN, m.FLY


def t_overall():
    a = m.build(x=330)
    render(actors(a, 0.01), (140, -760, 560), (343, 20, 0), "t_overall.png", [("最初の試験用レール（友人の CAD ＋ 台車のシャーシとストッパー）", 30, 1050, 28)], labels=[
        ("ストッパー（新）", (0, -40, 18), (90, -230)), ("コイル 9 個（レール 3 枚・687 mm）", (570, -20, 0), (40, -330)), ("ガイド", (150, 60, 10), (-30, 130)),
        ("床の丸磁石（上向きが N）", (618, 47.5, 0), (-330, 190)), ("台車のシャーシ（新）", (415, -40, H + 5), (60, -230)), ("ストッパー（新）", (687, 40, 18), (0, 130)),
        ("駆動磁石 4 個（新しく買う）", (330 - 85.5, 0, H + 10), (-60, 330)), ("電池・S3・IMU", (338, 0, H + 14), (60, 330))], label_size=22)


def t_cart_top():
    a = cq.Assembly(name="cart")
    m.add_cart(a, 0, 0, 0, False)
    render(actors(a, 0.01), (150, -270, 250), (0, 0, 0), "t_cart_top.png", [("台車を上から（基板の台を外したところ）", 30, 1050, 28)], labels=[
        ("前", (114, 0, 4), (110, 40)), ("下の面の極：前から S N S N", (f.DRV_X[0], 0, 10), (-80, 260)), ("駆動磁石 30 × 20 × 10、57 mm 間隔", (f.DRV_X[2], 0, 10), (120, 300)),
        ("浮上磁石の穴（下から入れる）", (f.LEV_X[2], -f.LEV_Y, m.BOSS_H), (150, -170)), ("基板の台を留める柱", (m.POST[2][0], m.POST[2][1], m.POST_H), (-190, -330)),
        ("ローラーの軸（樹脂か真ちゅうの M3）", (-m.ROLL_X, -m.ROLL_Y, 5), (100, -250))], label_size=22)


def t_cart_bottom():
    a = cq.Assembly(name="cart")
    m.add_cart(a, 0, 0, 0, False)
    render(actors(a, 0.01), (110, -240, -290), (0, 0, 0), "t_cart_bottom.png", [("台車を下から", 30, 1050, 28)], labels=[
        ("浮上磁石 8 個（下向きが N）", (f.LEV_X[0], -f.LEV_Y, f.LEV_UP), (-40, 190)), ("ローラー（皿ねじの頭を出さない）", (m.ROLL_X, m.ROLL_Y, -2), (-90, 250)),
        ("この裏に駆動磁石（厚さ 0.6 mm の底）", (f.DRV_X[2], 0, 0), (-30, -330))], label_size=22)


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


ALL = [t_overall, t_cart_top, t_cart_bottom, t_section]
if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    for fn in ALL:
        if not sys.argv[1:] or fn.__name__ in sys.argv[1:]:
            fn()
