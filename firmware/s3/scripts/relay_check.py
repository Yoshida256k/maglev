"""台車のいないコイルを飛ばすリレー（docs/decisions/013）の動きを、S3 2 台だけで確かめる。約 1 分。

コイルは全部直列。70 回巻きの計算値で、1 周を 5 つに分けた形と、リレーが足りないときの 4 つに分けた形を、模擬で走らせる。
本物のリレーが動く時間・接点の火花・コイルの電流は、ここでは分からない。

使い方（firmware/s3 で。モニターは閉じておく。リレー・ゲートドライバー・インバーターはつながない）:
    python scripts/relay_check.py
"""
import configparser
import sys
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board

COIL = {5: (0.84, 0.58), 4: (1.05, 0.73)}   # まとまり 1 つ・1 相の [ohm, mH]（1 個 0.21 ohm・0.145 mH を、4 個か 5 個直列）


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    g, c = (Board(n, cp[f"env:{n}"].get("custom_mac", ""), cp[f"env:{n}"].get("upload_port"), lambda *_: None)
            for n in ("ground", "cart"))
    time.sleep(0.5)

    def st(cmd="STATUS"):
        return kv(ask(g, f"INV {cmd}", "OK INV state="))

    def sim(cmd="GET"):
        return kv(ask(c, f"SIM {cmd}", "OK SIM"))

    def setp(**kw):
        for k, v in kw.items():
            if "OK" not in ask(g, f"INV SET {k} {v}", "OK INV SET"):
                check(f"SET {k} {v}", False)

    def off(**kw):
        st("RESET"), st("DISABLE"), state(g, "OFF", 5)
        setp(**kw)

    def relays():
        return int(st()["relay"], 16)

    def start(pos=100):
        """止まった台車を pos に置いて、待機させる"""
        off()
        sim(f"POS {pos}")
        time.sleep(0.05)
        st("ENABLE")
        return state(g, "IDLE")["state"] == "IDLE"

    def cruise(kmh, wait, secs):
        """走らせて、（速さの一覧, 飛ばしたまとまりの並び, 間に合わなかった回数, 模擬の値, 最後の状態, 振幅の平均）を返す"""
        st(f"SPEED {kmh}")
        time.sleep(wait)
        sim(), st()   # 発進のときの記録を消す
        v, seen, late, m, end = [], [], 0, [], time.time() + secs
        while time.time() < end:
            d = st()
            v.append(abs(float(d["v"])) * 3.6), m.append(abs(float(d["m"])))
            late += int(d["relay_late"])
            r = int(d["relay"], 16)
            if not seen or seen[-1] != r:
                seen.append(r)
        return v, seen, late, sim(), d, sum(m) / len(m)

    def stop(way):
        """止めて、（最後の状態, 逆向きに行きすぎた速さ [m/s]）を返す"""
        st("STOP")
        back, end = 0, time.time() + 4
        while time.time() < end:
            d = st()
            back = max(back, -way * float(d["v"]))
            if d["state"] in ("IDLE", "FAULT", "OFF"):
                break
        return d, back

    radio = 0

    def again(do):
        """無線の途切れ（まわりの電波しだい）で止まったときだけ、2 回までやり直す。do は、最後に見た状態を最初に返す"""
        nonlocal radio
        for _ in range(3):
            r = do()
            if r[0]["fault"] != "RADIO":
                break
            radio += 1
        return r

    # --- 準備 ---
    g.send("INV BEAT 0")
    for b in (g, c):
        b.send("ch 6")
    off()
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    setp(COURSE=0, TAU_MM=37.5, L_CART_MM=187.5, L_TRACK_MM=3000, KE=0.6, VDC=30, V_MAX=8.34, ACC_MAX=3, KP_V=0.6, KI_V=1.5)
    for x in ("0", "KE 0.6", "MASS 0.5", "FRICTION 0.15", "1"):
        sim(x)
    st("DIR FWD"), st("SIM 1")
    end = time.time() + 12
    while time.time() < end and not float(st()["age_ms"]) < 20:
        time.sleep(0.2)
    if not check("無線で台車の値が届いている", float(st()["age_ms"]) < 20):
        sys.exit("無線がつながらないので、ここで止める")

    # --- 分けた数ごとに走らせる ---
    for n, (r, l) in COIL.items():
        off(N_SEC=n, R_COIL=r, L_COIL=l, RELAY=0)
        sim(f"RING {n} {r} {l}")
        def whole():
            start()
            r = cruise(8, 2.5, 0.8)   # 振幅の上限 0.3 では、加速に時間がかかる
            return r[4], r
        d, (v, seen, late, s, _, m_all) = again(whole)
        check(f"{n} つ：リレーなし（全部使う）で 8 km/h", all(abs(x - 8) < 0.4 for x in v) and set(seen) == {0} and float(s["i_peak"]) < 2.75,
              f"{min(v):.2f}〜{max(v):.2f} km/h、振幅 {m_all:.3f}、電流の最大 {s['i_peak']} A、{d['fault']}")
        off(RELAY=1)
        for k in range(n - 1, 6):   # 残りが 2 つを下回る指示
            t = ask(g, "INV RELAY " + " ".join(str(i + 1) for i in range(k)), "INV")
            check(f"{n} つ：{k} つを飛ばす指示は断る（短絡する）", "ERR INV" in t and relays() == 0, t[:70])
        st("RELAY " + " ".join(str(i + 1) for i in range(n - 2)))
        check(f"{n} つ：{n - 2} つまでは手で飛ばせる", relays() == (1 << (n - 2)) - 1, f"{relays():05b}")
        st("RELAY NONE")
        check(f"{n} つ：RELAY NONE で、全部使う", relays() == 0)
        every = (1 << n) - 1
        pairs = {every & ~(1 << i | 1 << (i + 1) % n) for i in range(n)}   # 隣り合う 2 つを使い、残りを飛ばす
        for kmh, way, hot, name in ((3, "FWD", 1, "遅いとき（電流を切ってから切り替える）"), (12, "FWD", 1, "速いとき（通電したまま切り替える）"), (8, "REV", 1, "後へ"),
                                    (12, "FWD", 4, "V_HOTSWITCH = 4（12 km/h でも、電流を切ってから切り替える）")):
            def lap():
                off(V_HOTSWITCH=hot), st(f"DIR {way}"), start()
                r = cruise(kmh, 1.8, 4.2 if kmh < 5 else 1.8)
                end, back = stop(1 if way == "FWD" else -1)
                return end, r, back
            end, (v, seen, late, s, d, m), back = again(lap)
            full = {x for x in seen if bin(x).count("1") == n - 2}
            check(f"{n} つ：{name}", d["state"] == "SYNC" and all(abs(x - kmh) < 0.05 * kmh + 0.15 for x in v) and full <= pairs and len(full) >= n - 1
                  and late == 0 and float(s["cov_min"]) > 0.95 and float(s["i_short"]) < 0.3,
                  f"{min(v):.2f}〜{max(v):.2f} km/h、使った組み合わせ {len(full)} 通り、間に合わなかった回数 {late}、"
                  f"磁石が使っているコイルに乗る割合の最小 {s['cov_min']}、飛ばしたコイルの電流 {s['i_short']} A、{d['fault']}")
            check("　いつも 2 つ以上を使い、電流が上限（2.5 A）以内", all(bin(x).count("1") <= n - 2 for x in seen) and float(s["i_peak"]) < 2.75, f"最大 {s['i_peak']} A")
            if kmh == 8:
                check("　リレーなしより、低い電圧で同じ速さが出る", m < 0.85 * m_all, f"振幅 {m_all:.3f} → {m:.3f}")
            check("　止めると IDLE。逆向きへの行きすぎは 0.15 m/s 未満", end["state"] == "IDLE" and back < 0.15, f"{end['state']} {end['fault']}、{back:.3f} m/s")
        off(V_HOTSWITCH=1)
        st("DIR FWD")

    # --- 使えない設定・異常・位置決め ---
    off(N_SEC=5, R_COIL=COIL[5][0], L_COIL=COIL[5][1])
    sim(f"RING 5 {COIL[5][0]} {COIL[5][1]}")
    t = ask(g, "INV RELAY ALL", "INV")
    check("RELAY ALL は断る", "ERR INV" in t and relays() == 0, t[:70])
    for n in (2, 6):
        setp(N_SEC=n)
        start()
        t = ask(g, "INV SPEED 3", "INV")
        check(f"まとまりが {n} つの設定では、リレーを使う運転を断る", "ERR INV RELAY needs" in t, t[:70])
        off(N_SEC=5)
    def estop():
        start()
        st("SPEED 8")
        time.sleep(1.5)
        g.send("INV ESTOP")
        return (state(g, "FAULT", 3),)
    d, = again(estop)
    check("走行中の ESTOP → FAULT CMD・SD = Low", d["state"] == "FAULT" and d["fault"] == "CMD" and d["sd"] == "0", d["fault"])
    time.sleep(0.1)
    check("FAULT の後、リレーは全部 OFF（全部使う）", relays() == 0)
    for start_at, to in ((400, 650), (650, 560)):   # 600 mm がまとまり 1 と 2 の境目
        def goto():
            start(start_at)
            st(f"GOTO {to} {'FWD' if to > start_at else 'REV'}")
            end = time.time() + 6
            while (d := st())["state"] not in ("OFF", "FAULT") and time.time() < end:
                time.sleep(0.05)
            return d, float(sim()["x_mm"])
        d, x = again(goto)
        check(f"境目への GOTO（{start_at} → {to} mm）", d["state"] == "OFF" and d["fault"] == "NONE" and abs(x - to) <= 5, f"{x} mm {d['fault']}")
    st("RELAY 3 4 5")
    st("ENABLE"), state(g, "IDLE")
    st("RUN 2 0.05")
    time.sleep(0.3)
    check("手で選んだまま、周波数で回せる", relays() == 0b11100 and st()["state"] == "RUN")

    # --- 片付け ---
    off(), st("RELAY NONE"), st("SIM 0")
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    sim("0")
    for b in (g, c):
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    if radio:
        print(f"（無線の途切れで {radio} 回止まり、その項目をやり直した）")
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
