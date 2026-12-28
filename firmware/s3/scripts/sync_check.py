"""位置に合わせた運転（SPEED・GOTO）と、異常で止まる動きを、S3 2 台だけで確かめる。約 1 分。

台車のボードが走行を模擬し（SIM 1）、地上はその位置を無線で受けて PWM を出す。モーターも配線もいらない。
本物の磁石・コイルでの推力や精度は、ここでは分からない（制御のつながりと安全の動きの確認）。

使い方（firmware/s3 で。モニターは閉じておく。ゲートドライバー・インバーターはつながない）:
    python scripts/sync_check.py           # --log <ファイル> で受け取った行を残す
"""
import argparse
import configparser
import sys
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--log")
    a = ap.parse_args()
    log = open(a.log, "w", encoding="utf-8") if a.log else None

    def emit(name, text):
        if log:
            log.write(f"{time.time():.3f} {name:6s} | {text}\n")
            log.flush()

    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    g, c = (Board(n, cp[f"env:{n}"].get("custom_mac", ""), cp[f"env:{n}"].get("upload_port"), emit)
            for n in ("ground", "cart"))
    time.sleep(0.5)

    def st(cmd="INV STATUS"):
        return kv(ask(g, cmd, "OK INV state="))

    def sim(cmd="GET"):
        return kv(ask(c, f"SIM {cmd}", "OK SIM"))

    def setp(**kw):
        for k, v in kw.items():
            if "OK" not in ask(g, f"INV SET {k} {v}", "OK INV SET"):
                check(f"SET {k} {v}", False)

    def ready():
        st("INV RESET")
        st("INV DISABLE")
        state(g, "OFF")
        st("INV ENABLE")
        return state(g, "IDLE")["state"] == "IDLE"

    def speeds(secs):
        """secs 秒の間の、模擬した台車の速度 [km/h]"""
        out, end = [], time.time() + secs
        while time.time() < end:
            out.append(float(sim()["v"]) * 3.6)
        return out

    def fault(name, why, do, secs=3, limit_ms=None):
        """運転中に異常を起こし、why で止まって SD が Low になるか"""
        n = len(g.lines)
        do()
        d = state(g, "FAULT", secs)
        check(f"{name} → FAULT {why}・SD = Low", d["state"] == "FAULT" and d["fault"] == why and d["sd"] == "0",
              f"{d['state']} {d['fault']}")
        return g.lines[n:]

    # --- 準備 ---
    for b in (g, c):
        b.send("ch 6")
    check("台車が模擬走行に応える", sim("0")["on"] == "0")
    ring = "RING 1 0.48 0.38"   # 1 周を 1 つのまとまりとする。リレーで飛ばす形は、後で確かめる
    for x in ("KE 0.9", "MASS 0.5", "FRICTION 0.15", "OFFSET 0", "LOCK 0", ring):
        sim(x)
    g.send("INV BEAT 0")   # 前に使っていたアプリの見張りが残っていれば、やめさせる
    st("INV RESET")
    st("INV DISABLE")
    state(g, "OFF")
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    setp(COURSE=0, TAU_MM=37.5, L_CART_MM=187.5, L_TRACK_MM=3000, N_SEC=1, R_COIL=0.48, L_COIL=0.38, KP_V=0.3, KI_V=1.5, ACC_MAX=3)  # 円のコース（直線は rail_check.py、30 km/h は ring_check.py）
    st("INV SIM 0")
    st("INV DIR FWD")
    end = time.time() + 12
    while time.time() < end and not float(st()["age_ms"]) < 20:
        time.sleep(0.2)
    if not check("無線で台車の値が届いている", float(st()["age_ms"]) < 20):
        sys.exit("無線がつながらないので、ここで止める")

    # --- 使ってはいけない位置を断る ---
    ready()
    t = ask(g, "INV SPEED 5", "INV")
    check("位置が決まっていない台車では走らない", "ERR" in t and "POS" in t, t)
    sim("1")
    time.sleep(0.1)
    t = ask(g, "INV SPEED 5", "INV")
    check("模擬の値では、許可（INV SIM 1）がないと走らない", "ERR" in t and "SIM" in t, t)
    st("INV DISABLE")
    state(g, "OFF")
    st("INV SIM 1")

    # --- KE を測る前（KE = 0） ---
    ready()
    sim("POS 0")
    st("INV SPEED 20")
    time.sleep(2.5)
    v = speeds(0.5)
    st("INV STOP")
    d = state(g, "IDLE", 6)
    s = sim()
    check("KE = 0：電流は上限（2.5 A）を超えず、速度は 5 km/h ほどで頭打ち",
          float(s["i_peak"]) < 2.75 and 3 < max(v) < 7, f"最高 {max(v):.1f} km/h、電流の最大 {s['i_peak']} A")
    check("KE = 0：STOP で止まって IDLE", d["state"] == "IDLE" and abs(float(s["v"])) < 0.02, f"{d['state']} v={s['v']}")

    # --- 速度の制御 ---
    st("INV DISABLE")
    state(g, "OFF")
    setp(KE=0.9)
    ready()
    for kmh in (5, 10):
        st(f"INV SPEED {kmh}")
        time.sleep(1.5)
        v = speeds(1.0)
        check(f"SPEED {kmh}：±3 % で走り続ける", all(abs(x - kmh) < 0.03 * kmh for x in v), f"{min(v):.2f}〜{max(v):.2f} km/h")
    d, s = st(), sim()
    dx = (float(d["lap"]) * 3000 + float(d["x"]) - float(s["x_mm"]) + 1500) % 3000 - 1500
    check("1 周をまたいで走り、位置が合っている", float(s["x_mm"]) > 3000 and abs(dx) < 60, f"周回 {d['lap']}、差 {dx:.0f} mm（読む時刻の差を含む）")
    st("INV STOP")
    d = state(g, "IDLE", 5)
    s = sim()
    check("STOP → 減速して IDLE", d["state"] == "IDLE" and abs(float(s["v"])) < 0.02)
    check("加速・減速とも、電流が上限（2.5 A）以内", float(s["i_peak"]) < 2.75, f"最大 {s['i_peak']} A")
    st("INV DIR REV")
    st("INV SPEED 5")
    time.sleep(1.5)
    v = speeds(0.5)
    check("DIR REV：逆に走る", all(abs(x + 5) < 0.2 for x in v), f"{min(v):.2f}〜{max(v):.2f} km/h")
    st("INV DISABLE")
    d = state(g, "OFF", 5)
    check("走行中の DISABLE → 減速してから OFF", d["state"] == "OFF" and d["sd"] == "0" and abs(float(sim()["v"])) < 0.02)
    st("INV DIR FWD")

    # --- 位置決め ---
    setp(HOLD_TIMEOUT=500)
    for start, cmd, want in ((0, "GOTO 1000", 1000), (100, "GOTO 2900", -100), (0, "GOTO 500 FWD 1", 3500),
                             (500, "GOTO 480 REV", 480)):
        sim(f"POS {start}")
        time.sleep(0.05)
        ready()
        n = len(g.lines)
        st(f"INV {cmd}")
        d = state(g, "OFF", 9)
        s = sim()
        err = float(s["x_mm"]) - want
        check(f"{start} mm から {cmd}：着いてから SD = Low", d["state"] == "OFF" and abs(err) <= 5
              and any("ARRIVED" in t for t in g.lines[n:]) and any("HOLD END" in t for t in g.lines[n:]), f"ずれ {err:+.1f} mm")

    # --- 磁石の取り付けのずれを校正する ---
    sim("OFFSET 40")
    ready()
    st("INV DC 0 0.1 10")
    time.sleep(2)
    s = sim()
    check("直流励磁で引き寄せる間の電流（台車が動く分、少し超える）", float(s["i_peak"]) < 3.5, f"最大 {s['i_peak']} A")
    t = ask(g, "INV CAL", "INV CAL", 1)
    ofs = float(kv(t)["THETA_OFFSET"])
    st("INV STOP")
    state(g, "IDLE")
    check("CAL：40° のずれを見つける（摩擦の分 ±10°）", abs(ofs - 130) < 10, t)
    st("INV SPEED 5")
    time.sleep(1.5)
    v = speeds(0.3)
    s = sim()
    check("CAL の後、走れる", all(abs(x - 5) < 0.2 for x in v), f"{min(v):.2f}〜{max(v):.2f} km/h")
    sim("OFFSET 0")

    # --- 異常 ---
    setp_off = lambda **kw: (st("INV RESET"), st("INV DISABLE"), state(g, "OFF", 5), setp(**kw))

    def run():
        sim("POS 0")
        time.sleep(0.05)
        ready()
        st("INV SPEED 5")
        time.sleep(0.5)

    setp_off(THETA_OFFSET=90)
    run()
    sim("MUTE 8")
    time.sleep(0.1)
    check("8 ms の途切れでは止まらない", st()["state"] == "SYNC", st()["fault"])
    fault("無線が 300 ms 途切れる", "RADIO", lambda: sim("MUTE 300"))
    time.sleep(0.4)
    check("無線が戻っても、勝手に動き出さない", st()["state"] == "FAULT")
    run()
    fault("位置が 50 mm 飛ぶ", "POSJUMP", lambda: sim("JUMP 50"))
    run()
    fault("台車が動かなくなる", "STALL", lambda: sim("LOCK 1"))
    sim("LOCK 0")
    run()
    fault("位置が分からなくなる", "POS", lambda: sim("0"))
    sim(ring)
    setp_off(THETA_OFFSET=-90)
    sim("POS 0")
    time.sleep(0.05)
    ready()
    fault("THETA_OFFSET が 180° 違う", "WRONGWAY", lambda: st("INV SPEED 5"))
    setp_off(THETA_OFFSET=90)
    run()
    sim("OFFSET 180")   # ここから、ブレーキのつもりの力が逆に働く
    fault("減速中に、逆に加速する", "WRONGWAY", lambda: st("INV STOP"))
    sim("OFFSET 0")
    run()
    fault("ESTOP コマンド", "CMD", lambda: g.send("INV ESTOP"))
    run()
    fault("非常停止ボタン", "ESTOP", lambda: g.send("INV TEST ESTOP"))
    run()
    fault("過電流の信号", "OC", lambda: g.send("INV TEST OC"))
    run()
    fault("外の回路が SD を Low に引く", "SDLOW", lambda: g.send("INV TEST SDLOW"))
    setp_off(V_MAX=1.5)   # 5.4 km/h。1.2 倍の 1.8 m/s を超えたら止まる
    run()
    sim("PUSH 0.25")      # 1.39 → 1.64 m/s
    time.sleep(0.1)
    d = st()
    check("押されて少し速くなっても（V_MAX の 1.2 倍以内）、止まらない", d["state"] == "SYNC", f"{d['fault']} {d['v']} m/s、台車 {sim()['v']} m/s")
    time.sleep(0.5)
    fault("押されて速すぎる", "OVERSPEED", lambda: sim("PUSH 0.6"))
    st("INV RESET")
    st("INV DIR REV")
    run()
    fault("逆向きに走っていて速すぎる", "OVERSPEED", lambda: sim("PUSH -0.6"))
    st("INV RESET")
    st("INV DIR FWD")

    # --- 台車のいないコイルを飛ばすリレー（docs/decisions/013）：1 周を 5 つに分け、全部直列。70 回巻きの計算値で走らせる ---
    setp_off(N_SEC=5, R_COIL=0.84, L_COIL=0.58, KE=0.6, VDC=30, V_MAX=8.34)
    for x in ("RING 5 0.84 0.58", "KE 0.6", "MASS 0.5", "FRICTION 0.15"):
        sim(x)

    def relays():
        return int(st()["relay"], 16)

    def cruise(kmh, wait, secs=2.0):
        """走らせて、（速さの一覧, 飛ばしたまとまりの並び, 間に合わなかった回数, 模擬の値, 最後の状態, 振幅の平均）を返す"""
        st(f"INV SPEED {kmh}")
        time.sleep(wait)
        sim(), st()   # 発進のときの記録を消す
        v, seen, late, m, end = [], [], 0, [], time.time() + secs
        while time.time() < end:
            d = st()
            v.append(float(d["v"]) * 3.6), m.append(abs(float(d["m"])))
            late += int(d["relay_late"])
            r = int(d["relay"], 16)
            if not seen or seen[-1] != r:
                seen.append(r)
        return v, seen, late, sim(), d, sum(m) / len(m)

    def start(pos=100):
        sim(f"POS {pos}")
        time.sleep(0.05)
        ready()

    start()
    v, seen, late, s, d, m_all = cruise(8, 2)
    check("リレーなし（5 つ全部を使う）：8 km/h で走る", all(abs(x - 8) < 0.25 for x in v) and set(seen) == {0} and float(s["i_peak"]) < 2.75,
          f"{min(v):.2f}〜{max(v):.2f} km/h、振幅 {m_all:.3f}、電流の最大 {s['i_peak']} A")
    setp_off(RELAY=1)
    for bad, name in (("INV RELAY 1 2 3 4", "4 つ"), ("INV RELAY 1 2 3 4 5", "5 つ全部"), ("INV RELAY ALL", "ALL")):
        t = ask(g, bad, "INV")
        check(f"RELAY：{name}を飛ばす指示は断る（短絡する）", "ERR INV" in t and relays() == 0, t[:70])
    st("INV RELAY 1 3 5")
    check("RELAY：3 つまでは手で飛ばせる", relays() == 0b10101, f"{relays():05b}")
    st("INV RELAY NONE")
    check("RELAY NONE", relays() == 0)
    for n in (2, 6):
        setp(N_SEC=n)
        start()
        t = ask(g, "INV SPEED 3", "INV")
        check(f"まとまりが {n} つの設定では、リレーを使う運転を断る", "ERR INV RELAY needs" in t, t[:70])
        setp_off(N_SEC=5)
    pairs = {0b11100, 0b11001, 0b10011, 0b00111, 0b01110}   # 隣り合う 2 つを使い、残りの 3 つを飛ばす
    for kmh, way, name in ((3, "FWD", "遅いとき（電流を切ってから切り替える）"), (12, "FWD", "速いとき（通電したまま切り替える）"), (8, "REV", "後へ")):
        st(f"INV DIR {way}")
        start()
        v, seen, late, s, d, m = cruise(kmh, 2, 4.2 if kmh < 5 else 2.0)
        full = [r for r in seen if bin(r).count("1") == 3]
        check(f"リレー：{name}", d["state"] == "SYNC" and all(abs(abs(x) - kmh) < 0.05 * kmh + 0.15 for x in v) and set(full) <= pairs and len(set(full)) >= 4
              and late == 0 and float(s["cov_min"]) > 0.95 and float(s["i_short"]) < 0.3,
              f"{min(map(abs, v)):.2f}〜{max(map(abs, v)):.2f} km/h、使った組み合わせ {len(set(full))} 通り、間に合わなかった回数 {late}、"
              f"磁石が使っているコイルに乗る割合の最小 {s['cov_min']}、飛ばしたコイルの電流 {s['i_short']} A、{d['fault']}")
        check("　いつも 2 つ以上を使い、電流が上限（2.5 A）以内", all(bin(r).count("1") <= 3 for r in seen) and float(s["i_peak"]) < 2.75, f"最大 {s['i_peak']} A")
        if kmh == 8:
            check("　リレーなしより、低い電圧で同じ速さが出る", m < 0.8 * m_all, f"振幅 {m_all:.3f} → {m:.3f}")
    st("INV DIR FWD")
    start()
    st("INV SPEED 8")
    time.sleep(1.5)
    fault("リレー運転中の ESTOP", "CMD", lambda: g.send("INV ESTOP"))
    time.sleep(0.1)
    check("FAULT の後、リレーは全部 OFF（全部使う）", relays() == 0)
    for start_at, to in ((400, 650), (650, 560)):   # 600 mm がまとまり 1 と 2 の境目
        start(start_at)
        st(f"INV GOTO {to} {'FWD' if to > start_at else 'REV'}")
        d = state(g, "OFF", 6)
        x = float(sim()["x_mm"])
        check(f"境目への GOTO（{start_at} → {to} mm）", d["state"] == "OFF" and d["fault"] == "NONE" and abs(x - to) <= 5, f"{x} mm {d['fault']}")
    st("INV RELAY 3 4 5")
    ready()
    st("INV RUN 2 0.05")
    time.sleep(0.3)
    check("手で選んだまま、周波数で回せる", relays() == 0b11100 and st()["state"] == "RUN")
    st("INV DISABLE"), state(g, "OFF", 5), st("INV RELAY NONE")
    setp_off(RELAY=0, N_SEC=1, KE=0.9, R_COIL=0.48, L_COIL=0.38, VDC=24)
    sim(ring), sim("KE 0.9"), sim("MASS 0.5")
    run()
    g.stop = True
    g.thread.join(1)
    g.ser.close()
    time.sleep(1)
    g = Board("ground", cp["env:ground"].get("custom_mac", ""), cp["env:ground"].get("upload_port"), emit)
    time.sleep(0.3)
    d = st()
    check("走行中に操作アプリが切れる → OFF・SD = Low", d["state"] == "OFF" and d["sd"] == "0" and d["fault"] == "USB")

    # --- 片付け ---
    st("INV SIM 0")
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    sim("0")
    for b in (g, c):
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
