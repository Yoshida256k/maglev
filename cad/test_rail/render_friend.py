"""友人の STEP（parts/）だけを、そのままの形で図にする。何の部品かを確かめるためのもの（約 30 秒）

図は out/friend/ に書き出す。友人の形そのものなので、Git には入れない。
    python render_friend.py            # 全部
    python render_friend.py parts      # 部品の一覧だけ（parts / assembled / exploded）
"""
import os
import sys
import cadquery as cq
import test_rail_model as m
from render import actors, render

DIR = os.path.join(m.OUT, "friend")
C = {"rail": (0.78, 0.80, 0.83), "coil": (0.36, 0.40, 0.46), "guide": (0.45, 0.58, 0.72), "cart": (0.25, 0.50, 0.90), "roller": (0.97, 0.80, 0.30), "tee": (0.93, 0.50, 0.20)}


def pieces():
    """組み立て（zentai）の 20 個を、このモデルの座標に直して種類ごとに分ける"""
    s = [m.at(v) for v in m.load("zentai")]
    return {"rail": s[0:2], "guide": s[2:8], "coil": s[8:9], "tee": s[9:15], "roller": s[15:19], "cart": s[19:20]}


def scene(groups):
    a = cq.Assembly()
    for name, shapes in groups:
        for v in shapes:
            a.add(v, color=cq.Color(*C[name]))
    return actors(a, 0.02)


DOWN, INSIDE = ("下から", (0.55, -0.95, -0.75)), ("内側（台車の側）から", (0.55, 0.95, 0.45))


def cards():
    """名前、役目、種類、形、大きく写す度合い、上からの図の名札、もう 1 枚の向きと名札。点は部品の中心から"""
    p = pieces()
    g, c, t, o, w = p["guide"][0], p["coil"][0], p["tee"][0], p["roller"][0], p["cart"][0]
    return [
        ("re-ru", "レール（1 枚にコイル 3 個）", "rail", m.at(m.load("re-ru")[0]), 1.55,
         [("コイルの巻き枠が入る穴 φ73", (0, -20, -2), (110, -260)), ("床の丸磁石の穴 φ13.5（片側 14 個）", (24, 47.5, 6), (60, 200)), ("ガイドを留める穴 φ5.5", (34.5, -59.5, 1.7), (190, -110)), ("コイルの線を出す穴 φ3", (-76, -59.5, 3.2), (20, -190))],
         DOWN, [("巻き枠を下からねじで留める穴", (-10, 0, -8.7), (-110, 230))]),
        ("koiru", "コイルの巻き枠（コイル 1 個に 1 個）", "coil", c, 2.05,
         [("線の巻き始めを通す穴 φ1", (-25.6, 6.3, 5.5), (60, 150)), ("この溝に線を巻く（深さ 10・高さ 7 mm）", (6, -27, 0), (30, -190))],
         DOWN, [("レールの下から来るねじの穴 φ5.5", (-10, 0, -5.5), (0, -190))]),
        ("gaido", "ガイド（両側の壁。レールどうしもつなぐ）", "guide", g, 1.5,
         [("T 字の部品などを留めるねじ穴", (23.5, 2.5, 13.7), (60, 170)), ("レールに留めるねじ穴 φ3.5", (20, -5, -3.2), (-60, -170)), ("コイルの線を出す穴 φ3", (-38.5, -5, -1.7), (-60, -290))],
         INSIDE, [("内側に出た縁：台車が浮き上がりすぎるのを止める", (0, 5, 11), (40, 190))]),
        ("wa-ku_1", "台車の枠", "cart", w, 1.75,
         [("中に空洞はない（全部詰まった形）", (0, 0, 27), (0, 210))],
         DOWN, [("駆動磁石の穴（中央に 4 個、71.4 mm 間隔）", (-35.7, 0, -27), (-60, 250)), ("浮上磁石の穴（左右に 2 個ずつ）", (-84, 46.9, -27), (60, -110)), ("ローラーを付ける穴", (110.3, 50.1, -27), (-20, -160))]),
        ("ro-ta", "ローラー（台車の 4 つの角に付ける）", "roller", o, 2.4,
         [("この縁がガイドの壁に当たって回る", (0, -9.1, 0), (0, -170))], DOWN, []),
        ("sokutei", "T 字の部品（コイルごとに 1 個）", "tee", t, 2.05,
         [("ガイドの上に留めるねじ穴", (-15, 0, -20), (-40, -170))],
         INSIDE, [("丸磁石の穴 φ13.5。位置を測る目印？", (0, 2.5, 15.3), (-330, -90))]),
    ]


def card(name, title, kind, shape, near, top, second, labels2):
    from PIL import Image
    b = shape.BoundingBox()
    k = near * max(b.xlen, b.ylen, b.zlen)
    s = shape.moved(cq.Location(cq.Vector(-b.center.x, -b.center.y, -b.center.z)))
    dims = f"{b.xlen:.0f} × {b.ylen:.0f} × {b.zlen:.0f} mm"
    im = Image.new("RGB", (2200, 800), "white")
    for i, ((note, way), labels) in enumerate(((("上から", (0.55, -0.95, 0.75)), top), (second, labels2))):
        f = os.path.join(DIR, f"_{name}_{i}.png")
        render(scene([(kind, [s])]), tuple(v * k for v in way), (0, 0, 0), f, [(note, 20, 20, 26)] + ([(f"{name}：{title}", 20, 745, 34), (dims, 20, 700, 28)] if i == 0 else []),
               size=(1100, 800), labels=labels, label_size=25)
        im.paste(Image.open(f).convert("RGB"), (1100 * i, 0))
        os.remove(f)
    im.save(os.path.join(DIR, f"{name}.png"))
    return im


def parts():
    from PIL import Image, ImageDraw
    ims = [card(*c) for c in cards()]
    sheet = Image.new("RGB", (2 * 2200, 3 * 800), "white")
    for i, im in enumerate(ims):
        sheet.paste(im, (i % 2 * 2200, i // 2 * 800))
    d = ImageDraw.Draw(sheet)
    for x0, y0, x1, y1 in ((2200, 0, 2200, 2400), (0, 800, 4400, 800), (0, 1600, 4400, 1600)):
        d.line((x0, y0, x1, y1), fill=(150, 150, 160), width=3)
    sheet.resize((3300, 1800), Image.LANCZOS).save(os.path.join(DIR, "parts.png"))
    print("wrote parts.png")


def assembled():
    p = pieces()
    render(scene(p.items()), (-150, -620, 430), (225, 0, 10), os.path.join(DIR, "assembled.png"), [("友人の組み立てデータ（zentai）そのまま。レール 2 枚分", 30, 1050, 28)], labels=[
        ("台車の枠 wa-ku_1", (141, -20, 59), (-60, 190)), ("レール re-ru", (420, -30, 0), (60, -190)), ("ガイド gaido（両側）", (300, -64.5, 5), (0, -250)), ("巻き枠を入れる穴", (353, 8, -9), (-120, 300)),
        ("T 字の部品 sokutei（コイルごと）", (420, -57, 50), (-90, 170)), ("ローラー ro-ta（台車の下の 4 つの角）", (28, 50, 4), (0, 200))], label_size=22)


def exploded():
    p = pieces()
    up = lambda v, z, y=0: v.moved(cq.Location(cq.Vector(0, y, z)))
    side = lambda v, d: up(v, 0, d if v.BoundingBox().center.y > 0 else -d)
    g = [("rail", p["rail"]), ("guide", [side(v, 45) for v in p["guide"]]), ("coil", [up(v, 45) for v in p["coil"]]), ("roller", [up(v, 85) for v in p["roller"]]),
         ("cart", [up(v, 120) for v in p["cart"]]), ("tee", [up(v, 45, -45) for v in p["tee"]])]
    render(scene(g), (-190, -760, 560), (215, 0, 60), os.path.join(DIR, "exploded.png"), [("分解した図（位置をずらしただけで、形はそのまま）", 30, 1050, 28)], labels=[
        ("台車の枠 wa-ku_1", (141, -20, 179), (-60, 120)), ("ローラー ro-ta × 4", (251, -50, 89), (130, 60)), ("コイルの巻き枠 koiru", (10, 5, 45), (-240, -60)),
        ("レール re-ru", (430, 30, 0), (90, 130)), ("ガイド gaido", (60, -109, 5), (-90, -120)), ("T 字の部品 sokutei", (420, -102, 95), (20, 150))], label_size=22)


ALL = [parts, assembled, exploded]
if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    os.makedirs(DIR, exist_ok=True)
    for fn in ALL:
        if not sys.argv[1:] or fn.__name__ in sys.argv[1:]:
            fn()
