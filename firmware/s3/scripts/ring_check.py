"""円のコースを 30 km/h で走らせ、位置の検出・無線・制御が追いつくかを、S3 2 台だけで確かめる。約 1 分。

コイルは全部直列で、1 周を 5 つに分け、台車のいない所をリレーで飛ばす（docs/decisions/013）。リレーなしでも走らせる。
台車のボードが走行を模擬し、ホールセンサー 6 個と IMU の値も作る。
振幅 0.3・電流 2.5 A の上限を変えずに 30 km/h に届くよう、模擬のコイルは仮の値にしてある（電圧の内訳の割合は、本番の案に近い）。
本物の推力・ローラーの抵抗・磁石のばらつきは、ここでは分からない。

使い方（firmware/s3 で。モニターは閉じておく。ゲートドライバー・インバーターはつながない）:
    python scripts/ring_check.py
"""
import configparser
import sys
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board

R, L, KE, MASS = 0.2, 0.1, 0.42, 0.3   # 模擬のコイル（まとまり 1 つ・1 相 [ohm, mH]）・逆起電力・台車の重さ
LEAD = 6   # 30 km/h のときの進角 [°]。L で電流が遅れる分（約 3°）と、位置が伝わる遅れの分（約 3°）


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

    def far(cmd):
        c.send(cmd)
        n = len(c.lines)
        end = time.time() + 1.5
        while time.time() < end:
            for t in c.lines[n:]:
                if t.startswith(("OK HALL", "ERR HALL", "ERR")):
                    return t
            time.sleep(0.01)
        return ""

    def setp(**kw):
        for k, v in kw.items():
            if "OK" not in ask(g, f"INV SET {k} {v}", "OK INV SET"):
                check(f"SET {k} {v}", False)

    def finish():
        g.send("INV RESET"), g.send("INV DISABLE")
        state(g, "OFF", 6)
        st("SIM 0")
        ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
        far("HALL WAVE 76"), far("HALL 0")
        sim("0")
        for b in (g, c):
            b.stop = True
            b.thread.join(1)
            b.ser.close()
        print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
        sys.exit(1 if NG else 0)

    # --- 準備 ---
    g.send("INV BEAT 0")
    st("RESET"), st("DISABLE"), state(g, "OFF")
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    setp(COURSE=0, TAU_MM=37.5, L_CART_MM=187.5, L_TRACK_MM=3000, N_SEC=5, RELAY=1, R_COIL=R, L_COIL=L, KE=KE, VDC=30, ACC_MAX=3, KP_V=0.15, KI_V=0.75, THETA_LEAD=LEAD)
    sim("0")
    for x in (f"RING 5 {R} {L}", f"KE {KE}", f"MASS {MASS}", "FRICTION 0", "DRAG 0.015", "1", "IMU 1"):
        sim(x)
    end = time.time() + 25
    while time.time() < end and not float(st()["age_ms"]) < 20:
        time.sleep(0.2)
    if not check("無線で台車の値が届いている", float(st()["age_ms"]) < 20):
        finish()
    st("SIM 1")
    sim("HALL 1")
    far("HALL WAVE 75")   # 1 周 3000 mm を割り切れる間隔。SIM HALL 1 の後なので、本物のセンサーの設定は変わらない
    far("HALL CAL 1")
    sim("PUSH 0.4")   # 手で押して動かすのと同じ
    time.sleep(1.5)
    r = far("HALL CAL 0")
    check("手で押して 1 波より長く動かし、ホールセンサーを校正できる", r.startswith("OK HALL"), r[:120])
    sim("LOCK 1"), sim("POS 500"), sim("LOCK 0")
    far("HALL 1"), ask(g, "INV PLACE 500", "INV"), time.sleep(0.4)
    d = st()
    check("位置が分かる", d["pos"] == "1", f"{d['x']} mm")

    def gaps(n):
        """地上の 1 秒ごとの集計から、無線の途切れの最大 [ms]"""
        return max([int(kv(t)["gap_max"]) / 1000 for t in g.lines[n:] if " 1s recv=" in t] or [0])

    # --- 30 km/h ---
    for way, name in (("FWD", "前へ"), ("REV", "後へ")):
        st(f"DIR {way}"), st("ENABLE"), state(g, "IDLE")
        n = len(g.lines)
        st("SPEED 30")
        t0, v = time.time(), 0
        while time.time() - t0 < 12 and v < 29.5:
            v = abs(float(sim()["v"])) * 3.6
        d = st()
        check(f"{name}：30 km/h まで加速する", v >= 29.5 and d["state"] == "SYNC", f"{time.time() - t0:.1f} 秒、{d['state']} {d['fault']}")
        time.sleep(1)
        sim(), ask(c, "SIM ERR", "OK SIM ERR")
        vs, ms, late, most, t0 = [], [], 0, 0, time.time()
        while time.time() - t0 < 4:
            d = st()
            vs.append(abs(float(d["v"])) * 3.6), ms.append(abs(float(d["m"])))
            late += int(d["relay_late"])
            most = max(most, bin(int(d["relay"], 16)).count("1"))
        s, e = sim(), kv(ask(c, "SIM ERR", "OK SIM ERR"))
        check("　±2 % で走り続ける", d["state"] == "SYNC" and min(vs) > 29.4 and max(vs) < 30.6,
              f"{min(vs):.2f}〜{max(vs):.2f} km/h、振幅 最大 {max(ms):.3f}、{d['fault']}、無線の途切れ 最大 {gaps(n):.0f} ms")
        check("　ホールセンサーの位置が合っている（最大 5 mm）", 0 < float(e["n"]) and float(e["max"]) < 5, f"平均 {e['avg']}、最大 {e['max']} mm")
        check("　電圧の角度が、決めた進角から 5° 以内", 0 < float(e["ang_rms"]) and abs(abs(float(e["ang"])) - LEAD) < 5, f"平均 {e['ang']}°、実効値 {e['ang_rms']}°、最大 {e['ang_max']}°")
        check("　リレーの切り替えが間に合う（台車が、飛ばしたコイルに乗らない）", late == 0 and most == 3 and float(s["cov_min"]) > 0.9,
              f"間に合わなかった回数 {late}、磁石が使っているコイルに乗る割合の最小 {s['cov_min']}、飛ばしたコイルの電流 {s['i_short']} A")
        check("　コイルの電流が上限の 1.2 倍以内（角度の揺れの分）", 0.5 < float(s["i_peak"]) < 3, f"最大 {s['i_peak']} A（上限 2.5 A）。模擬の指令が遅れた間は {e['i_stale']} A（指令の古さ 最大 {e['age_max']} ms）")
        if way == "FWD":
            sim("GAP 10")
            time.sleep(0.2)
            d = st()
            check("　マーカーを 10 ms（83 mm）読めなくても、IMU で続ける", d["state"] == "SYNC", d["fault"])
        sim()
        x0 = float(sim()["x_mm"])
        st("STOP")
        d = state(g, "IDLE", 9)
        s = sim()
        check("　STOP で止まる", d["state"] == "IDLE" and abs(float(s["v"])) < 0.02 and float(s["i_peak"]) < 3,
              f"約 {abs(float(s['x_mm']) - x0) / 1000:.1f} m で停止、電流の最大 {s['i_peak']} A、{d['fault']}")
    st("DIR FWD"), st("SPEED 30")
    time.sleep(4)
    sim("MUTE 300")
    d = state(g, "FAULT", 2)
    check("30 km/h で無線が途切れる → FAULT RADIO・SD = Low", d["state"] == "FAULT" and d["fault"] == "RADIO" and d["sd"] == "0", d["fault"])
    finish()


if __name__ == "__main__":
    main()
