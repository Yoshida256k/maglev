"""台車の IMU（MPU6050）と、マーカーを読めない間に位置をつなぐ計算を確かめる。

使い方（firmware/s3 で。モニターは閉じておく。ゲートドライバー・インバーターはつながない）:
    python scripts/imu_check.py                 # 本物の IMU。台車を机に置き、触らない（約 40 秒）
    python scripts/imu_check.py --turn          # 手で左右に 1 回転ずつさせて、角度を比べる（約 1 分）
    python scripts/imu_check.py --turn --radio  # 同じ。台車は電池で動かし、地上から無線で値を読む（USB の線が絡まない）
    python scripts/imu_check.py --sim           # つなぐ計算を模擬で確かめる（IMU はいらない。地上もつなぐ。約 40 秒）
--log <ファイル> で受け取った行を残す。
"""
import argparse
import configparser
import sys
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board


def turns(imu):
    """手で左へ 1 回転、右へ 1 回転させ、それぞれの角度を見る"""
    print("\n台車の辺を本などのまっすぐな物に当てておき、机から持ち上げずに回す（全部で 120 秒以内）", flush=True)
    end, out = time.time() + 120, []
    for name in ("左", "右"):
        print(f"   {name}へ 1 回転させ、同じ辺を当てて 3 秒止める", flush=True)
        y0, still, y = float(kv(imu())["yaw"]), 0, 0
        while time.time() < end and still < 6:
            time.sleep(0.5)
            d = kv(imu())
            y = float(d["yaw"]) - y0
            still = still + 1 if abs(y) > 300 and float(d["max"]) < 3 else 0
        if not check(f"{name}へ 1 回転して止まった", still >= 6, f"{y:+.1f}°"):
            return
        out.append(abs(y))
        check("　360° ± 5 % に見える", abs(abs(y) - 360) <= 18, f"差 {(abs(y) / 360 - 1) * 100:+.1f} %")
    print(f"   左と右の平均 {sum(out) / 2:.1f}°、左と右の差 {out[0] - out[1]:+.1f}°（差が大きければ、止めた向きのずれ）")


def sensor(c, turn, radio):
    pre = "INV CART " if radio else ""

    def imu(cmd="GET", needle="IMU found"):
        for _ in range(3):  # 無線の返事は、まれに届かないことがある
            t = ask(c, f"{pre}IMU {cmd}", needle, 2)
            if t:
                break
        return t.removeprefix("CART ")

    if radio:
        end = time.time() + 12  # 台車が起動してから、地上を見つけるまで待つ
        while time.time() < end and "OK IMU" not in ask(c, "INV CART IMU GET", " IMU ", 1):
            time.sleep(0.5)
        if not check("無線で台車につながる", time.time() < end):
            print("   台車のスイッチと電池を確かめる")
            return
    d = kv(imu())
    end = time.time() + 5
    while d["found"] != "1" and time.time() < end:
        time.sleep(0.5)
        d = kv(imu())
    if not check("IMU が見つかる（SDA = GPIO9、SCL = GPIO8）", d["found"] == "1"):
        print("   電源・GND・SDA・SCL の 4 本と、はんだ付けを確かめる")
        return
    chip = {"68": "MPU6050", "70": "MPU6500 系", "71": "MPU9250 系"}.get(d["who"], "?")
    check("種類を読める", chip != "?", f"{chip}（who={d['who']}）")
    t = imu("CAL", " IMU ")
    if not check("校正できる（止まっている）", t.startswith("OK"), "" if t.startswith("OK") else t):
        return
    if turn:
        return turns(imu)
    d0, t0 = kv(imu()), time.time()
    means, sds = [], []
    win = d0["win"]
    print("   30 秒間、触らずに待つ", flush=True)
    while time.time() - t0 < 30:
        time.sleep(0.3)
        d = kv(imu())
        if d["win"] != win:
            win = d["win"]
            means.append(float(d["mean"])), sds.append(float(d["sd"]))
    d1, secs = kv(imu()), time.time() - t0
    n = int(d1["win"]) - int(d0["win"])
    check("1 秒に約 500 回読めて、エラーがない", n >= 28 and int(d1["n"]) >= 480 and d1["err"] == d0["err"] and d1["start"] == d0["start"],
          f"1 秒に {d1['n']} 回、エラー {int(d1['err']) - int(d0['err'])}、1 回の平均/最小 {d1['us']} µs")
    a = [float(x) for x in d1["acc"].split(",")]
    check("重力が 1 g に見える", abs(sum(x * x for x in a) ** 0.5 - 1) < 0.1, f"{sum(x * x for x in a) ** 0.5:.3f} g")
    mid = sorted(sds)[len(sds) // 2]  # 机の揺れで一瞬だけ上がることがあるので、中央の値で見る
    check("止まっているときの雑音が 0.3 °/s 以下", mid <= 0.3, f"中央 {mid:.3f} °/s、最大 {max(sds):.3f} °/s")
    drift = (float(d1["yaw"]) - float(d0["yaw"])) / secs
    # 位置に使うのは最長 0.2 秒の間の「変化」だけなので、0.5 °/s（円の周上で約 4 mm/s）でも足りる
    check("向きのずれが 0.5 °/s 以下", abs(drift) <= 0.5, f"{drift * 60:+.2f} °/分（0 点 {d1['bias']} °/s、{d1['t']} ℃）")
    print(f"   1 秒ごとの平均の幅 {max(means) - min(means):.3f} °/s")


def simulated(g, c):
    st = lambda cmd="STATUS": kv(ask(g, f"INV {cmd}", "INV"))
    sim = lambda cmd="GET": kv(ask(c, f"SIM {cmd}", "OK SIM"))
    hall = lambda cmd="GET": ask(c, f"HALL {cmd}", " HALL ")

    def off():
        st("RESET"), st("DISABLE")
        return state(g, "OFF", 6)

    def setp(**kw):
        for k, v in kw.items():
            if "OK" not in ask(g, f"INV SET {k} {v}", "OK INV SET"):
                check(f"SET {k} {v}", False)

    for b in (g, c):
        b.send("ch 6")
    off()
    g.send("INV BEAT 0")
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    end = time.time() + 12
    while time.time() < end and not float(st()["age_ms"]) < 20:
        time.sleep(0.2)
    if not check("無線で台車の値が届いている", float(st()["age_ms"]) < 20):
        return
    for x in ("0", "KE 0.9", "MASS 0.5", "FRICTION 0.15", "OFFSET 0", "LOCK 0", "RAIL 600 37.5 187.5 0.48 0.38", "1", "HALL 1"):
        sim(x)
    setp(L_RAIL_MM=600, TAU_MM=37.5, L_CART_MM=187.5, L_TRACK_MM=3000, R_COIL=0.48, L_COIL=0.38, KP_V=0.3, KI_V=1.5, ACC_MAX=3)   # 円のコースの寸法
    st("SIM 1"), hall("WAVE 75")
    # 直線で動かしながら、模擬のセンサーを校正してから、円に切り替える
    st("PLACE 260"), st("ENABLE"), state(g, "IDLE"), hall("CAL 1"), st("MOVE 370 2 0.1")
    state(g, "OFF", 12)
    if not check("模擬のホールセンサーの校正", "OK" in hall("CAL 0") and "on=1" in hall("1")):
        return
    setp(COURSE=0, KE=0.9, N_SEC=1)
    sim("RING 1 0.48 0.38")   # 円。1 周を 1 区間（全部直列）とする

    slow = []

    def run(kmh, imu, gap, wait):
        """走っている途中で gap ms だけマーカーを読めなくする。(状態, 位置の差の最大, 平均)。走っていなければ、差は nan"""
        off()
        sim(f"IMU {imu}")
        st("PLACE 300")
        time.sleep(0.25)
        st("ENABLE"), state(g, "IDLE")
        ask(c, "SIM ERR", "SIM ERR")
        st(f"SPEED {kmh}")
        time.sleep(wait)
        going = st()["state"] == "SYNC" and float(sim()["v"]) > 0.2
        if gap:
            sim(f"GAP {gap}")
        time.sleep(0.5)
        e = kv(ask(c, "SIM ERR", "SIM ERR"))
        d = st()
        for _ in range(0 if gap else 10):  # 計算が重くて、コマンドの返事が遅れていないか
            t = time.time()
            sim()
            slow.append(time.time() - t)
        if d["fault"] == "NONE":
            going = going and d["state"] == "SYNC" and int(e["n"]) > 300 and float(sim()["v"]) > 0.9 * kmh / 3.6
        return d, float(e["max"]) if going else float("nan"), float(e["avg"])

    # 模擬のセンサーには、取り付けのずれ（最大 0.4 mm）を入れてある。PLACE した所では、それだけで 0.23 mm の差になる（計算値）
    for kmh, lim_av, lim in ((5, 0.55, 1.5), (15, 0.75, 3)):
        d, mx, av = run(kmh, 0, 0, 2.5)
        check(f"SPEED {kmh}：ホールだけで走り、位置の差は平均 {lim_av} mm・最大 {lim} mm 以内", d["fault"] == "NONE" and mx < lim and abs(av) < lim_av,
              f"平均 {av:+.2f} mm、最大 {mx:.2f} mm、{d['fault']}")
    d, mx, _ = run(5, 0, 15, 2)
    check("IMU なし：マーカーが 15 ms 読めないと止まる", d["fault"] == "POS" and d["sd"] == "0" and mx == mx, d["fault"])
    d, mx, av = run(5, 1, 0, 2)
    check("IMU あり：0 点が 20 °/s ずれていても、位置の差は平均 0.55 mm・最大 1.5 mm 以内", d["fault"] == "NONE" and mx < 1.5 and abs(av) < 0.55,
          f"平均 {av:+.2f} mm、最大 {mx:.2f} mm、{d['fault']}")
    b0 = int(kv(hall())["bridge"])
    d, mx, _ = run(5, 1, 15, 2)
    check("IMU あり：一定の速さで 15 ms 読めなくても走り続ける", d["fault"] == "NONE" and mx < 3, f"差の最大 {mx:.2f} mm、{d['fault']}")
    d, mx, _ = run(5, 1, 25, 0.1)
    check("IMU あり：加速の途中で 25 ms 読めなくても走り続ける", d["fault"] == "NONE" and mx < 3, f"差の最大 {mx:.2f} mm、{d['fault']}")
    check("　IMU でつないだ回数を数えている", int(kv(hall())["bridge"]) >= b0 + 2)
    d, mx, _ = run(5, 1, 150, 2)
    check("IMU あり：長く（150 ms）読めなければ止まる", d["fault"] == "POS" and d["sd"] == "0" and mx == mx, d["fault"])

    # 模擬走行の計算が重いので、IMU を読まなくても 0.5 秒ほど遅れることがある（模擬でなければ、ふつう 0.1 秒以内）
    check("走行中も、台車が 1 秒以内に返事をする", max(slow) < 1, f"最大 {max(slow) * 1000:.0f} ms")

    off()
    st("SIM 0")
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    sim("0")


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--log")
    ap.add_argument("--turn", action="store_true")
    ap.add_argument("--radio", action="store_true")
    ap.add_argument("--sim", action="store_true")
    a = ap.parse_args()
    log = open(a.log, "w", encoding="utf-8") if a.log else None

    def emit(name, text):
        if log:
            log.write(f"{time.time():.3f} {name:6s} | {text}\n")
            log.flush()

    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    bs = [Board(n, cp[f"env:{n}"].get("custom_mac", ""), cp[f"env:{n}"].get("upload_port"), emit)
          for n in (("ground", "cart") if a.sim else ("ground",) if a.radio else ("cart",))]
    time.sleep(0.5)
    if a.sim:
        simulated(*bs)
    else:
        sensor(bs[0], a.turn, a.radio)
    for b in bs:
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
