"""位置センサーの見積もり：T 字の部品の磁石（76 mm おき・同じ向き）を、台車のホールセンサー N 個で読むとき（docs/decisions/009。数秒）

磁石の磁界は forces.py と同じ式。位置と速さの計算は firmware/s3/src/cart/hall.cpp と同じ。どれも計算値で、実物では確かめていない。
    python hall_field.py          # 波の形、個数の比べ、付け間違いの見つけやすさ、型番と磁石の重ね枚数
磁石は表示どおり（240 ミリテスラ）の強さとする。型番の比べだけは、控えめに N35 相当（forces.BR_LOW）とする
"""
import sys
import numpy as np
import forces as f

W, GAP = 76.0, 15.0                                                        # 磁石の間隔と、磁石の面からセンサーまで [mm]
TEE = np.array([f.RAIL * (k // 3) + f.COIL_X[k % 3] for k in range(1, 8)])   # 両端のコイルには付けない
X = np.arange(-200, 200.1, 0.5)
KP, KI = 4 * np.pi * 15, (2 * np.pi * 15) ** 2                             # hall.cpp の追いかける計算
MT = 30.0                                                                  # センサーの感度 [mV/mT]（例：DRV5055A2 を 3.3 V で使うとき。5 V での 50 からの換算）
wrap = lambda t: t - np.round(t)
_memo = {}
STACK, BR = 1, f.disc_br(f.DISC_T)                                         # T 字の部品 1 個に重ねる磁石の枚数と、その強さ [T]
SENSORS = (("DRV5055A2", 30.0), ("49E", 9.0), ("49E（低めの品）", 6.0))      # 3.3 V での感度 [mV/mT]。5 V の値から、電圧に比例するとして換算（49E は 14 → 9）


def field(gap, dz=0.0):
    """磁石 1 個が、面から gap・上下に dz 離れた線の上に作る磁界 [mT]（面に垂直な向き）。gap は 0.25 mm 刻みの表から補間する"""
    def one(j):
        k = (j, dz, STACK, BR)
        if k not in _memo:
            p, out = f.disc(), 0
            for off, q in ((0, 1), (f.DISC_T * STACK, -1)):
                y = j / 4 + off
                out = out + (q * BR / (4 * np.pi) * p[:, 2] * y / ((X[:, None] - p[:, 0]) ** 2 + y * y + (dz - p[:, 1]) ** 2) ** 1.5).sum(1)
            _memo[k] = out * 1e3
        return _memo[k]
    i, u = int(gap * 4), gap * 4 % 1
    return one(i) * (1 - u) + one(i + 1) * u


def volts(n, x, gap=GAP, dz=0.0, dgap=0.0, seed=0, pitch=None):
    """台車の中央が x のときの n 個の電圧 [mV]。磁石の強さ ±5 %・位置 ±0.5 mm、センサーの感度 ±10 %・距離 ±0.5 mm、コイルの磁界 0.15 mT、雑音 2 mV"""
    r, pitch = np.random.default_rng(seed), pitch or (12.7 if n == 6 else W / n)
    g, e, gain, d = r.uniform(.95, 1.05, 7), r.uniform(-.5, .5, 7), MT * r.uniform(.9, 1.1, n), r.uniform(-.5, .5, n)
    b = [sum(gi * np.interp(x + (k - (n - 1) / 2) * pitch - c - ei, X, field(gap + dgap + d[k], dz), 0, 0) for gi, ei, c in zip(g, e, TEE)) for k in range(n)]
    coil = 0.15 * np.cos(np.arange(n) * pitch / f.TAU * np.pi + 0.7) if dz else np.zeros(n)
    return np.array([1650 + gain[k] * (b[k] + coil[k]) + r.normal(0, 2, len(x)) for k in range(n)])


def combine(v, c, h):
    n = len(v)
    p = 2 * np.pi * (np.arange(n) - (n - 1) / 2) / n
    u = (v - c[:, None]) / h[:, None] * 2 / n
    return (u * np.cos(p)[:, None]).sum(0), -(u * np.sin(p)[:, None]).sum(0)


def calibrate(v):
    """HALL CAL と同じ。中心、振れ、大きさ、動いた波の数、大きさのむら（平均との比の最小と最大）"""
    c, h = (v.max(1) + v.min(1)) / 2, (v.max(1) - v.min(1)) / 2
    a, b = combine(v, c, h)
    r = np.hypot(a, b)
    return c, h, r.mean(), wrap(np.diff(np.arctan2(b, a) / (2 * np.pi))).sum(), r.min() / r.mean(), r.max() / r.mean()


def track(v, cal, x, speed):
    """1 ms ごとの電圧から位置と速さを追いかける。戻り値：位置の誤差の最大 [mm]、速さの読みの揺れ [%]、読めなかった回数"""
    c, h, amp, turn = cal[:4]
    a, b = combine(v, c, h)
    m, r = np.sign(turn) * np.arctan2(b, a) / (2 * np.pi), np.hypot(a, b) / amp
    t, w, T, V, bad = m[0], speed / W, [], [], 0
    for mi, ri in zip(m, r):
        t += w * 1e-3
        e = wrap(mi - t)
        if ri < 0.4 or ri > 1.8 or abs(e) > 0.35:
            bad += 1
        else:
            t, w = t + KP * e * 1e-3, w + KI * e * 1e-3
        T.append(t), V.append(w)
    k = len(x) // 10
    e = np.array(T[k:]) * W - x[k:]
    return np.abs(e - np.median(e)).max(), np.abs(np.array(V[k:]) * W / speed - 1).max() * 100, bad


def main():
    global STACK, BR, MT
    sys.stdout.reconfigure(encoding="utf-8")
    print("距離 | 振れ（片側）[mT] | 波の形：平均と、1〜5 倍の成分（振れを ±1 としたとき。src/cart/sim.cpp に使う）")
    for gap in (8, 10, 15, 20, 25):
        s = np.arange(0, W, 0.5)
        y = sum(np.interp(s + k * W, X, field(gap), 0, 0) for k in range(-3, 4))
        h, F = (y.max() - y.min()) / 2, np.fft.rfft((y - (y.max() + y.min()) / 2) / ((y.max() - y.min()) / 2)) / len(y)
        print(f"{gap:3d} | {h:5.1f} | {F[0].real:+.2f}  " + " ".join(f"{2 * abs(q):.3f}" for q in F[1:6]))
    v1 = 1 / 3.6 * 1000
    go, run = np.arange(300, 500, 0.5), np.arange(125, 562, v1 * 1e-3)
    print("\n個数 間隔 距離 | 1 km/h：位置の誤差 [mm]・速さの読みの揺れ [%]・読めない回数（ばらつきを 3 通り変えた最大。高さ ±1.5 mm のずれ込み）")
    for n in (3, 4, 5, 6, 8):
        for gap in (10, 15, 20):
            r = np.array([track(volts(n, run, gap, 1.5, 0.3, s), calibrate(volts(n, go, gap, 0, 0, s)), run, v1) for s in range(3)]).max(0)
            print(f"{n:3d} {W / n:5.1f} {gap:3d} | {r[0]:5.1f} {r[1]:4.0f} {r[2]:4.0f}")
    print("\n付け間違い（6 個・15 mm）| 動いた波の数、大きさのむら（0.75 未満か 1.35 を超えると、校正を断る）")
    v = volts(6, go)
    flip, swap, cut = v.copy(), v.copy(), v.copy()
    flip[2] = 3300 - flip[2]
    swap[[2, 3]] = swap[[3, 2]]
    cut[2] = 1200 + np.random.default_rng(1).normal(0, 2, len(go))
    for name, u in (("正しい", v), ("3 番が裏返し", flip), ("3 番と 4 番が逆", swap), ("3 番が断線（振れが小さい）", cut)):
        q = calibrate(u)
        print(f"  {name}：{abs(q[3]):.2f} 波、{q[4]:.2f}〜{q[5]:.2f}、振れの最小 {q[1].min():.0f} mV")
    print("\n型番と重ね枚数（6 個。基板は動かさず、磁石を重ねると面が 2.4 mm ずつ近づく。磁石は控えめに N35 相当）| 振れの最小、位置の誤差、速さの読みの揺れ、読めない回数")
    BR = f.BR_LOW
    for name, MT in SENSORS:
        for STACK in (1, 2, 3):
            gap, r = GAP - (STACK - 1) * f.DISC_T, []
            for s in range(3):
                c = calibrate(volts(6, go, gap, 0, 0, s))
                r.append((-c[1].min(), *track(volts(6, run, gap, 1.5, 0.3, s), c, run, v1)))
            r = np.array(r).max(0)
            print(f"  {name}・{STACK} 枚（{gap:.1f} mm）：±{-r[0]:.0f} mV、{r[1]:.1f} mm、{r[2]:.0f} %、{r[3]:.0f} 回")


if __name__ == "__main__":
    main()
