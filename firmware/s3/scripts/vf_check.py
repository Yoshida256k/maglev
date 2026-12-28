"""地上の、パラメータ・V/f 制限・ランプの順序・直流励磁・回る向き・FAULT の解除を確かめる。約 40 秒。

使い方（firmware/s3 で。モニターは閉じておく。ゲートドライバー・インバーターはつながない）:
    python scripts/vf_check.py             # 地上だけでよい
"""
import configparser
import math
import sys
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board

SET = dict(VDC=24, R_COIL=1.07, L_COIL=1.2, V_DROP=0, I_COIL_MAX=2.5, I_INV_MAX=10, N_SEC=1, RELAY=0, M_ABS=0.3)


def limit(f, p=SET, sections=1):
    """要求仕様 3.3 の式に、素子で減る電圧 V_DROP を足したもの。ファームウェアとは別に計算して比べる。
    sections：直列につないで使っているまとまりの数（既定の試験用レールは、全体で 1）"""
    x = 2 * math.pi * abs(f) * p["L_COIL"] * 1e-3 * sections
    i = min(p["I_COIL_MAX"], p["I_INV_MAX"])
    return min(p["M_ABS"], math.hypot(i * p["R_COIL"] * sections + p["V_DROP"], i * x) / (p["VDC"] / 2))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    sec = cp["env:ground"]
    g = Board("ground", sec.get("custom_mac", ""), sec.get("upload_port"), lambda *_: None)
    time.sleep(0.5)

    def st(cmd="INV STATUS"):
        return kv(ask(g, cmd, "OK INV state="))

    def refuse(name, cmd):
        t = ask(g, cmd, "ERR INV", 1)
        check(f"拒否：{name}", "ERR" in t, t)

    def watch(until, secs):
        """STATUS を続けて読み、until を満たすまでの (f, m, mlim) を返す"""
        out, end = [], time.time() + secs
        while time.time() < end:
            d = st()
            out.append((float(d["f"]), float(d["m"]), float(d["mlim"])))
            if until(d):
                return out
        out.append((math.nan,) * 3)  # 時間切れは不合格にする
        return out

    def within(rows):
        return all(m <= limit(f) + 2e-4 and abs(lim - limit(f)) < 2e-4 for f, m, lim in rows)

    # --- パラメータ ---
    g.send("INV BEAT 0")   # 前に使っていたアプリの見張りが残っていれば、やめさせる
    st("INV RESET")
    st("INV DISABLE")
    state(g, "OFF")
    check("既定値に戻す", "OK" in ask(g, "INV DEFAULTS", "INV DEFAULTS"))
    n = len(g.lines)
    ask(g, "INV GET", "OK INV GET")
    got = {t.split()[1].split("=")[0]: float(t.split("=")[1].split()[0]) for t in g.lines[n:] if t.startswith("PRM ")}
    check("GET：全項目が切れずに届き、既定値が仕様どおり", all(got.get(k) == v for k, v in SET.items()) and len(got) >= 9, str(got))
    refuse("範囲の外の値", "INV SET VDC 31")
    refuse("数でない値", "INV SET VDC nan")
    refuse("振幅の上限を 0.3 より上げる", "INV SET M_ABS 0.8")
    refuse("ない名前", "INV SET NOPE 1")
    check("拒否した後も値は変わらない", "VDC=24 " in ask(g, "INV GET VDC", "PRM"))
    ask(g, "INV SET VDC 12", "OK INV SET")
    check("SET → GET", "VDC=12 " in ask(g, "INV GET VDC", "PRM"))
    ask(g, "INV SET VDC 24", "OK INV SET")

    # --- 素子で減る電圧と、リレーの有無での電流の上限（出力は切ったまま、0 Hz の上限を見る） ---
    now = {}

    def lim0(name, sections=1, **kw):
        for k, v in kw.items():
            ask(g, f"INV SET {k} {v}", "OK INV SET")
        want = limit(0, {**SET, **now, **kw}, sections)
        now.update(kw)
        got = float(st()["mlim"])
        check(name, abs(got - want) < 2e-4, f"mlim {got:.4f}（計算 {want:.4f}）")

    refuse("V_DROP = 1.6", "INV SET V_DROP 1.6")
    lim0("V_DROP = 1.0 の分だけ上限が上がる", V_DROP=1.0)
    lim0("円：使っている 5 つ分の抵抗で決まる", 5, V_DROP=0, COURSE=0, N_SEC=5, R_COIL=0.2)
    st("INV RELAY 1 4 5")
    lim0("手で 3 つ飛ばすと、すぐに 2 つ分の上限に下がる", 2)
    ask(g, "INV SET T_RELAY_OFF_MAX 200", "OK INV SET")   # 途中の値を見られるように、長くする
    st("INV RELAY NONE")
    lim0("使うほうへ戻した直後は、まだ 2 つ分のまま（確実になるまで上げない）", 2)
    time.sleep(0.3)
    lim0("時間がたつと 5 つ分に戻る", 5)
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    now.clear()
    lim0("既定（直線・リレーなし・V_DROP = 0）に戻る")

    # --- V/f 制限とランプの順序 ---
    st("INV ENABLE")
    state(g, "IDLE")
    refuse("運転の準備中（有効化中）の SAVE", "INV SAVE")
    st("INV RUN 200 0.3 100")
    refuse("運転中の SET", "INV SET VDC 12")
    refuse("運転中の DIR", "INV DIR REV")
    up = watch(lambda d: d["f"] == "200.000" and abs(float(d["m"]) - limit(200)) < 2e-4, 6)
    check("加速：ずっと m ≤ m_limit(f)、最後は上限ちょうど", within(up) and len(up) > 20,
          f"{len(up)} 点、200 Hz で m {up[-1][1]:.4f}（計算 {limit(200):.4f}）")
    check("加速中も m が出ている（0 のまま f だけ上がらない）", any(20 < f < 100 and m > 0.03 for f, m, _ in up))
    st("INV RUN 5 0.3 400")
    dn = watch(lambda d: d["f"] == "5.000", 6)
    check("減速：m を先に下げ、ずっと m ≤ m_limit(f)", within(dn) and len(dn) > 5,
          f"{len(dn)} 点、5 Hz で m {dn[-1][1]:.4f}（計算 {limit(5):.4f}）")
    st("INV STOP")
    state(g, "IDLE")

    # --- 直流励磁 ---
    refuse("DC の m = 0.31", "INV DC 0 0.31")
    for deg in (90, 210):
        st(f"INV DC {deg} 0.08 3")
        time.sleep(1.6)  # 120° 動くのに 1.33 秒
        s = st()
        d = kv(ask(g, "INV PROBE", "INV PROBE"))
        want = [0.5 + 0.04 * math.sin(math.radians(deg + o)) for o in (0, -120, 120)]
        got = [float(x) for x in d["mean"].split(",")]
        check(f"直流励磁 {deg}°：電気角と 3 相の duty", s["state"] == "DC" and abs(float(s["theta"]) - deg) < 0.2
              and all(abs(a - b) < 0.002 for a, b in zip(want, got)), f"θ {s['theta']}、duty {d['mean']}")
    st("INV DC 210 0.3 1")
    time.sleep(0.3)
    d = st()
    check("直流励磁も 0 Hz の上限で止まる", abs(float(d["m"]) - limit(0)) < 2e-4, f"m {d['m']}（計算 {limit(0):.4f}）")
    check("時間がたつと自動で止まる", state(g, "IDLE", 3)["state"] == "IDLE"
          and any("DC TIMEOUT" in t for t in g.lines))

    # --- 回る向き ---
    # ピンの読み取りが約 0.4 µs 刻みなので、m が 0.1 だと位相の読みが ±1.5° ほど揺れる。電流の上限を一時的に上げ、m = 0.3 で見る
    ask(g, "INV SET I_COIL_MAX 10", "OK INV SET")
    for way, sign in (("REV", -1), ("FWD", 1)):
        st(f"INV DIR {way}")
        check(f"DIR {way}", st()["dir"] == way)
        st("INV RUN 100 0.3 1000")
        watch(lambda d: d["f"] == "100.000" and float(d["m"]) > 0.299, 3)
        d = kv(ask(g, "INV PROBE", "INV PROBE"))
        check(f"{way}：回る向きと 3 相の順番", abs(float(d["f"]) - sign * 100) < 0.5 and abs(float(d["phV"]) + 120) < 1.5
              and abs(float(d["phW"]) - 120) < 1.5, f"f {d['f']}  V {d['phV']}  W {d['phW']}")
        st("INV STOP")
        state(g, "IDLE")

    ask(g, "INV SET I_COIL_MAX 2.5", "OK INV SET")

    # --- ESTOP コマンドと RESET ---
    st("INV RUN 100 0.1 1000")
    d = st("INV ESTOP")
    check("ESTOP → FAULT・SD = Low", d["state"] == "FAULT" and d["sd"] == "0" and d["fault"] == "CMD")
    refuse("FAULT のままの ENABLE", "INV ENABLE")
    check("RESET → OFF", st("INV RESET")["state"] == "OFF")
    st("INV ENABLE")
    state(g, "IDLE")
    st("INV RUN 100 0.1 1000")
    ask(g, "INV TEST SDLOW", "INV TEST")
    d = state(g, "FAULT", 1)
    check("外の回路が SD を Low に引く → FAULT SDLOW・SD = Low", d["state"] == "FAULT" and d["sd"] == "0" and d["fault"] == "SDLOW", d["fault"])
    st("INV RESET")

    # --- 保存：書いて、再起動しても残り、既定値に戻せる ---
    ask(g, "INV SET R_COIL 0.5", "OK INV SET")
    check("SAVE", "OK" in ask(g, "INV SAVE", "INV SAVE"))
    g.send("reboot")
    time.sleep(4)
    check("再起動しても残る", "R_COIL=0.5 " in ask(g, "INV GET R_COIL", "PRM", 6))
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    check("既定値を保存し直す", "OK" in ask(g, "INV SAVE", "INV SAVE"))

    g.stop = True
    g.thread.join(1)
    g.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
