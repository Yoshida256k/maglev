"""試験用レールの力の概算：浮く力・前後に引っかかる力・推力（docs/decisions/008）

磁石を「両面に磁荷のある板」、コイルを細い輪の集まりとして足し合わせる。鉄のねじ・渦電流・磁石の減磁は入れていない。
丸磁石はダイソーの「超強力マグネット 13 mm」（φ13 × 2.4 mm、表示は 240 ミリテスラ）。表示どおりなら 1.39 T になる（disc_br）。
駆動磁石の強さと巻数も、実物を測るまで【仮】。
台車は 2 種類ある。角形の駆動磁石の台車（本番と同じ磁石）と、丸磁石だけで作るテスト用の台車（--disc 2、--disc 3。decisions/011）。
テスト用では、丸磁石の強さを控えめに N35 相当（BR_LOW）とする。表示どおりとするときは --br 1.39 を付ける。
単位は、引数と表示は mm、計算の中は m。

使い方:
    python forces.py            # 角形の駆動磁石の台車（約 20 秒）
    python forces.py --disc 2   # 丸磁石だけの台車。推進用は 2 枚重ね
    python forces.py --check    # 公式との比較
    python forces.py --original   # もとの枠の磁石の配置のまま
    python forces.py --t 2 --up 8.5 --mass 0.32 --turns 70    # 厚さだけ変えると、強さは 240 mT に合わせる
    python forces.py --float 45 # 磁石の強さ：筒の中で浮かせたときのすき間 [mm] から求める（README の「磁石の強さを測る」。数字を省くと表だけ）
    python forces.py --tune     # 磁石の強さごとの、スペーサーの枚数と推力の表（約 1 分）。--disc 3 も
    python forces.py --cog      # 前後に引っかかる力の表。模擬の台車（firmware/s3/src/cart/sim.cpp）とアプリ（app/web/js/drive/slip.js）に貼る
"""
import argparse
import functools
import sys
import numpy as np

MU0 = 4e-7 * np.pi
# ---------- メンバーのレール（読んだ値） ----------
RAIL = 229.0                                   # 1 枚の長さ
FLOOR_X = [10.5 + 16 * k for k in range(14)]   # 床の磁石の x（1 枚の中）
FLOOR_Y = 47.5                                 # コイルの中心線から、床の磁石の列まで
COIL_X = [38.5, 114.5, 190.5]
POCKET = 2.5                                   # 磁石の穴の深さ（レールも台車も）
R_DISC = 6.5
DISC_T, DISC_MT = 2.4, 240.0                    # 丸磁石の厚さ（商品ページ）と、表面の中心の磁束密度 [mT]（パッケージの表示）
BR_DRV, BR_MAX = 1.2, 1.45                     # 駆動磁石（N35）の残留磁束密度 [T] と、ネオジム磁石で普通に手に入る上限
BR_LOW = 1.2                                   # 丸磁石を控えめに見るとき（N35 相当）
MAG_RHO = 7.5e-3                               # ネオジム磁石の密度 [g/mm3]
FLOAT_N = 3                                    # 強さを測るとき、上下とも重ねる枚数。2 枚以下だと、筒の中で裏返るおそれがある
COIL_R, COIL_Z = (25.0, 35.0), (-9.0, -2.0)    # 巻線の半径と高さ（レールの上面が 0）
H_MIN, H_MAX = 2.0, 5.0                        # 台車の下面の高さ：ローラーがレールに着く／ガイドの縁に着く
ROLLER = 110.3                                 # 台車の中心からローラーの軸まで
TAU = 57.0
# ---------- 台車（中心からの x。+x が前） ----------
LEV_X = [-96, -72, 72, 96]                     # 浮上磁石（片側）。24 mm は床の磁石の間隔の 1.5 倍で、引っかかりが打ち消し合う
LEV_Y = 45.5                                   # 中心線から浮上磁石まで
LEV_POCKET, SPACER = 13.5, 1.0                 # 浮上磁石の穴の深さと、奥に入れるスペーサー 1 枚の厚さ
LEV_UP = LEV_POCKET - DISC_T - 2 * SPACER      # 浮上磁石の下面を、台車の下面からどれだけ引っ込めるか（スペーサー 2 枚）
SIDE_GAP = 0.3                                 # ローラーと壁のすき間（片側）
DRV_X = [-85.5, -28.5, 28.5, 85.5]
DRV = (30.0, 20.0, 10.0)                       # 駆動磁石：前後 × 横 × 厚さ
DRV_UP = 0.6                                   # 駆動磁石の下に残す板の厚さ
# ---------- 丸磁石だけの台車（テスト用。disc_cart.py）：1 極に、前後 2 × 横 3 か所。1 か所に 2 枚か 3 枚重ねる ----------
DISC_PITCH = 14.5
DISC_AT = [(sx * DISC_PITCH / 2, sy * DISC_PITCH) for sx in (-1, 1) for sy in (-1, 0, 1)]
DISC_MASS = {2: 0.30, 3: 0.35}                 # 台車の重さ [kg]（disc_cart.py の weights()）
DISC_LEV_UP = {2: LEV_POCKET - DISC_T - 4 * SPACER, 3: LEV_POCKET - DISC_T - 6 * SPACER}   # 磁石が弱い（BR_LOW）ときの枚数（--tune で求めた）


def disc(r=R_DISC, n=6):
    p = []
    for i in range(n):
        rr, m = (i + 0.5) / n * r, max(6, round(2 * np.pi * (i + 0.5)))
        a = (np.arange(m) + 0.5) * 2 * np.pi / m
        p.append(np.c_[rr * np.cos(a), rr * np.sin(a), np.full(m, rr / m)])
    p = np.vstack(p)
    p[:, 2] *= np.pi * r * r / p[:, 2].sum()
    return p


def rect(lx, ly, n=8):
    x, y = np.meshgrid(((np.arange(n) + .5) / n - .5) * lx, ((np.arange(n) + .5) / n - .5) * ly)
    return np.c_[x.ravel(), y.ravel(), np.full(n * n, lx * ly / n / n)]


def cluster(n=3):
    """丸磁石だけの台車の、駆動磁石 1 極分"""
    d = disc(n=n)
    return np.vstack([np.c_[d[:, 0] + x, d[:, 1] + y, d[:, 2]] for x, y in DISC_AT])


def disc_br(t):
    """表面の中心が DISC_MT になる、厚さ t [mm] の丸磁石の残留磁束密度 [T]。上限を超えるなら上限にする"""
    return min(BR_MAX, 2 * DISC_MT * 1e-3 * np.hypot(t, R_DISC) / t)


def pair(a, ta, b, tb, dx, dy, gap, br, brb=None):
    """a（上面が z=0、N 上）が、b（下面が z=gap、N 下）を押す力 [N]。dx・gap は配列"""
    f = np.zeros(np.broadcast(dx, gap).shape + (3,))
    wa, wb = br * a[:, 2] * 1e-6, (brb or br) * b[:, 2] * 1e-6
    for za, qa in ((0, 1), (-ta, -1)):
        for zb, qb in ((0, 1), (tb, -1)):
            d = [np.asarray(v)[..., None, None] * 1e-3 + (b[:, i, None] - a[None, :, i]) * 1e-3 for i, v in ((0, dx), (1, dy))]
            z = np.asarray(gap + zb - za)[..., None, None] * 1e-3 * np.ones_like(d[0])
            w = qa * qb * wb[:, None] * wa[None, :] / (4 * np.pi * MU0) / (d[0] ** 2 + d[1] ** 2 + z ** 2) ** 1.5
            f += np.stack([(w * v).sum((-1, -2)) for v in (*d, z)], -1)
    return f


DX = np.arange(-120.0, 120.1, 1.5)
GAPS = np.arange(1.5, 18.1, 0.5)
XS0 = -50.0


def table(a, ta, b, tb, dy, br, brb=None):
    return np.stack([pair(a, ta, b, tb, DX, dy, np.full(len(DX), g), br, brb) for g in GAPS])


def row(tab, floor, xs):
    """床の磁石の列全体が、位置 xs の磁石 1 個を押す力の表 [高さ, xs, 向き]"""
    out = np.zeros((len(tab), len(xs), 3))
    for x in floor:
        for k in range(3):
            for j in range(len(tab)):
                out[j, :, k] += np.interp(xs - x, DX, tab[j, :, k], left=0, right=0)
    return out


def look(tab, x, gap):
    """表から、2 方向の直線補間で力を読む"""
    i = np.clip(x - XS0, 0, tab.shape[1] - 1.001)
    j = np.clip((gap - GAPS[0]) / 0.5, 0, len(GAPS) - 1.001)
    i0, j0 = i.astype(int), j.astype(int)
    u, v = (i - i0)[..., None], (j - j0)[..., None]
    return (tab[j0, i0] * (1 - u) + tab[j0, i0 + 1] * u) * (1 - v) + (tab[j0 + 1, i0] * (1 - u) + tab[j0 + 1, i0 + 1] * u) * v


def float_gap(br):
    """強さ br [T] の丸磁石を FLOAT_N 枚ずつ、筒の中で反発させて浮かせたときの、向かい合う面のすき間 [mm]。上の磁石の重さとつり合う所"""
    g, t, d = np.arange(20, 80.1, 0.5), FLOAT_N * DISC_T, disc()
    w = np.pi * R_DISC ** 2 * t * MAG_RHO * 9.81e-3
    return np.interp(w, pair(d, t, d, t, np.zeros(len(g)), 0.0, g, br)[::-1, 2], g[::-1])


def coil_b(p, a=np.linspace(0, 2 * np.pi, 120, endpoint=False)):
    """1 A・1 ターンのコイルが点 p [mm] に作る磁界 [T]"""
    out, n = 0, 0
    for r in np.linspace(*COIL_R, 7)[1::2]:
        for z in np.linspace(*COIL_Z, 7)[1::2]:
            s = np.c_[r * np.cos(a), r * np.sin(a), np.full(len(a), z)] * 1e-3
            dl = np.c_[-np.sin(a), np.cos(a), 0 * a] * r * 1e-3 * 2 * np.pi / len(a)
            d = p[:, None] * 1e-3 - s[None]
            out, n = out + 1e-7 * (np.cross(dl[None], d) / np.linalg.norm(d, axis=-1)[..., None] ** 3).sum(1), n + 1
    return out / n


@functools.lru_cache(1)
def coil_table():
    """コイルの半径方向の磁界の表 [T]（1 A・1 ターン）。中心からの距離 1 mm・高さ 0.5 mm 刻み"""
    r = np.arange(0, 261.0)
    return np.array([coil_b(np.c_[r, 0 * r, np.full(len(r), z)])[:, 0] for z in np.arange(0, 32.1, 0.5)])


def drive_force(xs, h, shape, t, br):
    """駆動磁石 1 個（N 下）が、x だけ離れたコイル 1 個から受ける前後の力 [N/(A・ターン)]"""
    tab, out = coil_table(), 0
    for z, q in ((h, 1), (h + t, -1)):
        x = shape[:, 0] + np.asarray(xs)[:, None]
        r = np.hypot(x, shape[:, 1])
        i, j = np.minimum(r.astype(int), tab.shape[1] - 2), int(z * 2)
        u, v = r - i, z * 2 - j
        b = (tab[j, i] * (1 - u) + tab[j, i + 1] * u) * (1 - v) + (tab[j + 1, i] * (1 - u) + tab[j + 1, i + 1] * u) * v
        out = out + (q * br / MU0 * shape[:, 2] * 1e-6 * b * x / np.maximum(r, 1e-9)).sum(1)
    return out


def drive_force_direct(xs, h, shape, t, br):
    """同じ力を、表を使わずに求める（--check 用）"""
    out = np.zeros(len(xs))
    for i, x in enumerate(xs):
        for z, q in ((h, 1), (h + t, -1)):
            p = np.c_[shape[:, 0] + x, shape[:, 1], np.full(len(shape), z)]
            out[i] += (q * br / MU0 * shape[:, 2] * 1e-6 * coil_b(p)[:, 0]).sum()
    return out


def flux(xs, h, shape, t, br):
    """同じ磁石がコイルに通す磁束 [Wb/ターン]。磁石を磁気モーメントの集まりとして、力とは別のやり方で求める（--check 用）"""
    out = np.zeros(len(xs))
    for i, x in enumerate(xs):
        for z in h + t * (np.arange(5) + .5) / 5:
            p = np.c_[shape[:, 0] + x, shape[:, 1], np.full(len(shape), z)]
            out[i] += (-br / MU0 * shape[:, 2] * 1e-6 * t * 1e-3 / 5 * coil_b(p)[:, 2]).sum()
    return out


def check():
    d = disc()
    m = 1.2 / MU0 * np.pi * (R_DISC * 1e-3) ** 2 * 2e-3
    for g in (60.0, 100.0):
        f = pair(d, 2, d, 2, np.array([0.0]), 0.0, np.array([g]), 1.2)[0, 2]
        th = 3 * MU0 * m * m / (2 * np.pi * ((g + 2) * 1e-3) ** 4)
        print(f"磁石どうし、{g:.0f} mm：計算 {f:.3e} N、遠い距離の公式 {th:.3e} N（比 {f / th:.3f}）")
    fine = pair(disc(n=14), 2, disc(n=14), 2, np.array([0.0, 8.0]), 0.5, np.array([2.0, 2.0]), 1.2)
    rough = pair(d, 2, d, 2, np.array([0.0, 8.0]), 0.5, np.array([2.0, 2.0]), 1.2)
    print("磁石どうし、すき間 2 mm：点を約 5 倍にしたときの差", np.round((rough / fine - 1)[:, 2] * 100, 1), "%")
    x, s = np.arange(-60, 61, 2.0), rect(*DRV[:2])
    f, e = drive_force(x, 5.6, s, DRV[2], 1.2), np.gradient(flux(x, 5.6, s, DRV[2], 1.2), 2e-3)
    k = np.abs(f).argmax()
    print(f"推力 {f[k]:.3e} N/A と逆起電力 {e[k]:.3e} V/(m/s)（1 ターン、x = {x[k]:.0f} mm。比 {f[k] / e[k]:.3f}。1 になるはず）")
    c = cluster()
    a, b = drive_force(x, 4.1, c, 7.2, 1.2), drive_force_direct(x, 4.1, c, 7.2, 1.2)
    r, m = float_gap(1.2) + FLOAT_N * DISC_T, 1.2 / MU0 * np.pi * (R_DISC * 1e-3) ** 2 * FLOAT_N * DISC_T * 1e-3
    print(f"浮かせたときのすき間（1.2 T）：その距離での遠い距離の公式の力 {3 * MU0 * m * m / (2 * np.pi * (r * 1e-3) ** 4) * 1e3:.1f} mN、上の磁石の重さ {np.pi * R_DISC ** 2 * FLOAT_N * DISC_T * MAG_RHO * 9.81:.1f} mN")
    print(f"推力：コイルの磁界の表を使ったときと、使わないときの差は最大 {np.abs(a - b).max() / np.abs(b).max() * 100:.2f} %")


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--original", action="store_true", help="もとの枠の磁石の配置（すべて丸磁石）")
    ap.add_argument("--disc", type=int, choices=(2, 3), help="丸磁石だけの台車（テスト用）。推進用の磁石を重ねる枚数")
    ap.add_argument("--cog", action="store_true", help="引っかかる力の表（レール 1 枚分）だけを出す")
    ap.add_argument("--float", type=float, nargs="?", const=0.0, metavar="MM", help="筒の中で浮かせたときのすき間から、丸磁石の強さを求める")
    ap.add_argument("--tune", action="store_true", help="丸磁石の強さごとの、スペーサーの枚数と推力")
    ap.add_argument("--rails", type=int, default=3)
    ap.add_argument("--t", type=float, default=DISC_T, help="丸磁石の厚さ [mm]")
    ap.add_argument("--br", type=float, help="丸磁石の残留磁束密度 [T]（省略すると、表面が 240 mT になる値。--disc では 1.2）")
    ap.add_argument("--brd", type=float, default=BR_DRV, help="駆動磁石の残留磁束密度 [T]")
    ap.add_argument("--mass", type=float, help="台車の重さ [kg]（磁石込み。省略すると 0.32、--disc では見込みの重さ）")
    ap.add_argument("--turns", type=float, default=70)
    ap.add_argument("--amp", type=float, default=2.5, help="コイルの電流のピーク [A]")
    ap.add_argument("--mu", type=float, default=0.2, help="ローラーの摩擦係数")
    ap.add_argument("--lev", type=float, nargs="+", default=LEV_X)
    ap.add_argument("--up", type=float, help="浮上磁石を引っ込める量 [mm]")
    ap.add_argument("--drv", type=float, nargs=3, default=DRV)
    a = ap.parse_args()
    if a.check:
        return check()
    if a.float is not None:
        return show_float(a.float)
    if a.tune:
        a.disc = a.disc or 2
    a.br = a.br or (BR_LOW if a.disc else disc_br(a.t))
    a.mass = a.mass or (DISC_MASS[a.disc] if a.disc else 0.32)
    a.up = a.up or (DISC_LEV_UP[a.disc] if a.disc else LEV_UP)
    if a.disc:
        a.brd = a.br                                        # 床の磁石も推進用も、同じ丸磁石
    if a.original:
        a.brd = a.br
    if a.tune:
        return tune(a)
    r = balance(a)
    if a.cog:
        return cog_table(a, r)
    report(a, r)


@functools.lru_cache(None)
def floor_tables(t, disc_n, original, ly, rails, dt, drv):
    """床の磁石の列が、浮上磁石 1 個・駆動磁石 1 極を押す力の表（どちらも 1 T のとき。力は強さの積に比例する）"""
    d = disc()
    dshape = cluster() if disc_n else d if original else rect(*drv)
    floor = np.array([RAIL * r + x for r in range(rails) for x in FLOOR_X])
    xs = np.arange(XS0, RAIL * rails + 50.1, 1.0)
    return row(table(d, t, d, t, FLOOR_Y - ly, 1.0), floor, xs), row(table(d, t, dshape, dt, FLOOR_Y, 1.0), floor, xs)


def balance(a):
    """台車がレールの端から端まで動く間の、高さ・傾き・前後の力を求める"""
    lev, ly, dx, dt, dup, dshape, pol = np.array(a.lev), LEV_Y, np.array(DRV_X), a.drv[2], DRV_UP, rect(*a.drv[:2]), [1, -1, 1, -1]
    if a.original:
        lev, dx, dt, dup, dshape = np.array([-84.0, 84.0]), np.array([-107.1, -35.7, 35.7, 107.1]), a.t, POCKET - a.t, disc()
        a.up, ly = POCKET - a.t, 46.95
    if a.disc:
        dt, dshape = a.disc * a.t, cluster()
    d = disc()
    floor = np.array([RAIL * r + x for r in range(a.rails) for x in FLOOR_X])
    coils = np.array([RAIL * r + x for r in range(a.rails) for x in COIL_X])
    sink = POCKET - a.t                                     # 床の磁石の上面が、レールの面からどれだけ低いか
    xs = np.arange(XS0, RAIL * a.rails + 50.1, 1.0)
    tl, td = floor_tables(a.t, a.disc, a.original, ly, a.rails, dt, tuple(a.drv[:2]))
    tl, td = tl * a.br * a.br, td * a.br * a.brd
    cx = np.arange(114.0 + 30, RAIL * a.rails - 114 - 30 + 0.1, 1.0)     # 台車の中心
    w = a.mass * 9.81

    def mag(z, th):
        """高さ z [mm]・傾き th [mm/mm] のときの (前後の力, 浮く力, 前を上げる向きのモーメント)"""
        fx = fz = my = 0
        for x, tab, up, sgn, sides in [(x, tl, a.up, 1, 2) for x in lev] + [(x, td, dup, s, 2) for x, s in zip(dx, pol)]:
            f = look(tab, cx + x, z + th * x + up + sink) * sgn * sides
            fx, fz, my = fx + f[:, 0], fz + f[:, 2], my + f[:, 2] * x
        return fx, fz, my

    def contact(z, th, k=20.0):
        f = m = push = 0
        for s in (-ROLLER, ROLLER):
            h = z + th * s
            c = k * np.maximum(H_MIN - h, 0) - k * np.maximum(h - H_MAX, 0)
            f, m, push = f + c, m + c * s, push + np.abs(c)
        return f, m, push

    z, th = np.full(len(cx), 4.0), np.zeros(len(cx))
    for i in range(2500):
        _, fz, my = mag(z, th)
        cf, cm, push = contact(z, th)
        ez, em = fz - w + cf, my + cm
        z, th = z + 0.012 * ez, th + 0.012 * em / ROLLER ** 2
        if max(np.abs(ez).max(), np.abs(em).max() / ROLLER) < 0.01:
            break
    fx, fz, _ = mag(z, th)
    hf, hr = z + th * ROLLER, z - th * ROLLER
    # 壁に寄ったときに、壁へ押し付けられる力（左右の差）。高さ 3.5 mm
    fy = [row(pair(d, a.t, d, a.t, DX, FLOOR_Y - ly + g, np.full(len(DX), 3.5 + a.up + sink), a.br)[None], floor, xs)[0, :, 1] for g in (-SIDE_GAP, SIDE_GAP)]
    side = sum(np.interp(cx + x, xs, fy[0] - fy[1]) for x in lev)
    lift = {h: mag(np.full(len(cx), h), th * 0)[1] for h in (H_MIN, 3.0, 4.0, H_MAX)}
    return dict(cx=cx, coils=coils, dx=dx, dt=dt, dup=dup, dshape=dshape, pol=pol, w=w, steps=i + 1, left=np.abs(ez).max(),
                fx=fx, hf=hf, hr=hr, lift=lift, push=push, side=np.abs(side))


def show_float(mm):
    b = np.arange(1.0, 1.501, 0.05)
    g = np.array([float_gap(x) for x in b])
    print(f"丸磁石を {FLOAT_N} 枚ずつ、筒の中で反発させて浮かせたときのすき間：" + "、".join(f"{x:.2f} T {y:.1f} mm" for x, y in zip(b, g)))
    if mm:
        print(f"すき間 {mm} mm → {np.interp(mm, g, b):.2f} T" + ("（表の外。磁石の向き・枚数・筒の引っかかりを確かめる）" if not g[0] <= mm <= g[-1] else ""))


def tune(a):
    """磁石の強さごとに、レールに着かない一番少ないスペーサーの枚数を選び、必要な力と推力を出す"""
    print(f"推進用 {a.disc} 枚重ね・台車 {a.mass * 1000:.0f} g\nすき間 [mm] | 強さ [T] | スペーサー | 浮く高さ 平均・最小 [mm] | 要る力 [N] | 推力 [N]（{a.amp} A） | 要る電流 [A]")
    for br in (1.0, 1.1, 1.2, 1.3, 1.4):
        a.br = a.brd = br
        for n in range(9):
            a.up = LEV_POCKET - a.t - n * SPACER
            if a.up < 2:
                break
            r = balance(a)
            low = np.minimum(r["hf"], r["hr"])
            if low.min() > H_MIN + 0.2:
                break
        need = (np.abs(r["fx"]) + a.mu * r["push"]).max()
        f = thrust(a, r, 3.5)[0].mean()
        print(f"{float_gap(br):.1f} | {br} | {n} 枚 | {low.mean():.1f}・{low.min():.1f} | {need:.2f} | {f:.2f} | {need / f * a.amp:.1f}", flush=True)


def cog_table(a, r, n=76):
    """真ん中のレール 1 枚の間の、前後に引っかかる力 [mN]。i 番目は、台車の中心がレールの始まりから RAIL × i ÷ n [mm] のとき"""
    x = RAIL * (1 + np.arange(n) / n)
    t = np.rint(np.interp(x, r["cx"], r["fx"]) * 1000).astype(int)
    back = np.interp((r["cx"] - RAIL) % RAIL, RAIL * np.arange(n + 1) / n, np.append(t, t[0])) / 1000
    print(f"// 前後に引っかかる力 [mN]。{RAIL:.0f} mm ごとの繰り返し（{n} 等分）。最大 {np.abs(r['fx']).max():.2f} N、表にしたときの差は最大 {np.abs(back - r['fx']).max():.2f} N")
    for i in range(0, n, 19):
        print("  " + ", ".join(map(str, t[i:i + 19])) + ",")


def thrust(a, r, h):
    """高さ h [mm] のとき、コイルに正弦波を位置に合わせて流したときの、場所ごとの推力 [N] と、1 A あたりの値"""
    xs, cx = np.arange(-200, 200.1, 4.0), r["cx"]
    k = drive_force(xs, h + r["dup"], r["dshape"], r["dt"], a.brd) * a.turns
    K = np.zeros((3, len(cx)))
    for c, x0 in enumerate(r["coils"]):
        for x, s in zip(r["dx"], r["pol"]):
            K[c % 3] += s * np.interp(cx + x - x0, xs, k, left=0, right=0)
    el = 2 * np.pi * (cx[None] - np.arange(3)[:, None] * 76) / (2 * TAU)
    best = max(((K * np.sin(el + p)).sum(0) for p in np.linspace(0, 2 * np.pi, 72, endpoint=False)), key=lambda f: f.mean())
    return best * a.amp, best


def report(a, r):
    cx, dx, w, fx, hf, hr, push = (r[k] for k in "cx dx w fx hf hr push".split())
    print("台車：" + (f"丸磁石だけ（推進用は {a.disc} 枚重ね・{a.disc * len(DISC_AT) * len(dx)} 個）" if a.disc else "もとの枠" if a.original else "角形の駆動磁石"))
    print(f"丸磁石 厚さ {a.t} mm・Br {a.br:.2f} T（表面の中心 {a.br / 2 * a.t / np.hypot(a.t, R_DISC) * 1000:.0f} mT）・引っ込め {a.up} mm、台車 {a.mass * 1000:.0f} g（{w:.2f} N）、レール {a.rails} 枚。つり合いの計算 {r['steps']} 回、残り {r['left']:.3f} N")
    for h, f in r["lift"].items():
        print(f"  高さ {h:.0f} mm に保ったときの浮く力：平均 {f.mean():.2f} N、最小 {f.min():.2f}、最大 {f.max():.2f}")
    low = np.minimum(hf, hr)
    print(f"  浮く高さ（低いほうの端）：平均 {low.mean():.1f} mm、最小 {low.min():.1f}。レールに着く範囲 {(low < H_MIN + .02).mean() * 100:.0f} %、ガイドの縁に着く範囲 {(np.maximum(hf, hr) > H_MAX - .02).mean() * 100:.0f} %")
    cog, fr = np.abs(fx).max(), a.mu * push
    print(f"  前後に引っかかる力：最大 {cog:.2f} N（中心が {cx[np.abs(fx).argmax()]:.0f} mm のとき）、ガイドの縁での摩擦：平均 {fr.mean():.2f}、最大 {fr.max():.2f} N（係数 {a.mu}）")
    print(f"  壁へ押し付けられる力：最大 {r['side'].max():.2f} N（ローラーが転がって受けるので、必要な力には入れない）")
    need = np.abs(fx) + fr
    # 推力：9 個のコイルに正弦波を流し、位置に合わせたとき
    tot = []
    for hh in (H_MIN, 3.5, H_MAX):
        total, best = thrust(a, r, hh)
        tot.append(total)
        print(f"  推力（{a.amp} A・{a.turns:.0f} 回、高さ {hh} mm）：平均 {tot[-1].mean():.2f} N、最小 {tot[-1].min():.2f} N。逆起電力 {np.abs(best).mean() / 1.5:.2f} V/(m/s)")
    f = tot[1]
    print(f"  必要な力（引っかかり＋縁の摩擦）は最大 {need.max():.2f} N。推力（高さ 3.5 mm）が足りない範囲 {(f < need).mean() * 100:.0f} %。足りる電流の目安 {(need / f).max() * a.amp:.1f} A")


if __name__ == "__main__":
    main()
