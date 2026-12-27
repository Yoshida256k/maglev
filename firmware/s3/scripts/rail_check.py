"""直線のレールでの運転（センサーなし・ホールセンサーあり）を、S3 2 台だけで確かめる。約 2 分。

台車のボードが走行を模擬する（SIM RAIL：両端に壁のある、最初の試験用レール 687 mm）。モーターも配線もいらない。
本物の磁石・コイルでの推力や精度は、ここでは分からない（制御のつながりと、端で止まることの確認）。

使い方（firmware/s3 で。モニターは閉じておく。ゲートドライバー・インバーターはつながない）:
    python scripts/rail_check.py           # --log <ファイル> で受け取った行を残す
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

    st = lambda cmd="STATUS": kv(ask(g, f"INV {cmd}", "INV"))
    sim = lambda cmd="GET": kv(ask(c, f"SIM {cmd}", "OK SIM"))
    text = lambda cmd: ask(g, f"INV {cmd}", "INV")

    def setp(**kw):
        for k, v in kw.items():
            if "OK" not in ask(g, f"INV SET {k} {v}", "OK INV SET"):
                check(f"SET {k} {v}", False)

    def far(cmd):
        """無線で台車へコマンドを送り、返事を待つ"""
        n = len(g.lines)
        g.send(f"INV CART {cmd}")
        end = time.time() + 2
        while time.time() < end:
            for t in g.lines[n:]:
                if t.startswith("CART "):
                    return t[5:]
            time.sleep(0.01)
        return ""

    def off():
        st("RESET")
        st("DISABLE")
        state(g, "OFF", 6)

    def go(place, *cmds, secs=20):
        """place mm に置いて cmds を実行し、OFF になるまでの (状態, 届いた行, 模擬の台車)"""
        off()
        n = len(g.lines)
        st(f"PLACE {place}")
        time.sleep(0.25)
        st("ENABLE")
        state(g, "IDLE")
        sim()
        for x in cmds:
            t = text(x)
            if "ERR" in t:
                return kv(""), [t], sim()
        d = state(g, "OFF", secs)
        return d, g.lines[n:], sim()

    # --- 準備 ---
    for b in (g, c):
        b.send("ch 6")
    off()
    g.send("INV BEAT 0")   # 前に使っていたアプリの見張りが残っていれば、やめさせる
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    check("最初の設定は直線", kv(ask(g, "INV GET COURSE", "PRM"))["COURSE"] == "1")
    st("DIR FWD")
    end = time.time() + 12
    while time.time() < end and not float(st()["age_ms"]) < 20:
        time.sleep(0.2)
    if not check("無線で台車の値が届いている", float(st()["age_ms"]) < 20):
        sys.exit("無線がつながらないので、ここで止める")
    for x in ("0", "KE 0.4", "MASS 0.32", "FRICTION 0.3", "OFFSET 0", "LOCK 0"):
        sim(x)
    st("SIM 1")
    r = far("SIM RAIL 687 57 228 1.07 1.2")
    check("地上から無線で台車のコマンドを実行できる", "OK SIM" in r and "rail=687" in r and "tau=57" in r, r[:60])
    check("知らないコマンドは断る", far("ABC").startswith("ERR"))
    far("SIM 1")

    # --- センサーなし（MOVE） ---
    off()
    d = st()
    lo, hi = float(d["xlo"]), float(d["xhi"])
    st("ENABLE"), state(g, "IDLE")
    check("置いた位置を教えるまで動かさない", "ERR" in text("MOVE 450 1 0.1") or d["est"] == "1")
    off()
    st("PLACE 330"), st("ENABLE"), state(g, "IDLE")
    t = text(f"MOVE {hi - 10:.0f} 1 0.1")
    check("端に近すぎる目標は断る", "ERR" in t and "out of range" in t, t)
    d, ls, s = go(330, "MOVE 580 2 0.2")
    check("MOVE：330 → 580 mm。着いてから SD = Low", d["sd"] == "0" and any("MOVED" in x for x in ls) and any("HOLD END" in x for x in ls)
          and abs(float(s["x_mm"]) - 580) < 8, f"台車 {s['x_mm']} mm、電流の最大 {s['i_peak']} A")
    check("　壁に当たらず、電流は 3.5 A 未満（引き寄せの間は少し超える）", s["hits"] == "0" and float(s["i_peak"]) < 3.5)
    d, ls, s = go(570, "MOVE 330 2 0.2 2")
    check("MOVE：2 往復して元の位置へ戻る", d["state"] == "OFF" and abs(float(s["x_mm"]) - 570) < 8 and s["hits"] == "0", f"{s['x_mm']} mm")
    sim("OFFSET 60")
    d, ls, s = go(350, "MOVE 550 1.5 0.2")
    e = float(s["x_mm"]) - 550
    check("MOVE：電気角が合っていなくても、ずれは磁極の間隔（57 mm）以内", abs(e) < 57 and s["hits"] == "0", f"ずれ {e:+.1f} mm")
    sim("OFFSET 0")
    off(), st("PLACE 330"), st("ENABLE"), state(g, "IDLE")
    st("MOVE 580 1 0.2")
    time.sleep(1.6)
    st("DISABLE")
    d = state(g, "OFF", 4)
    s = sim()
    check("MOVE の途中で止める → 減速して SD = Low", d["state"] == "OFF" and 332 < float(s["x_mm"]) < 560 and abs(float(d["xest"]) - float(s["x_mm"])) < 10,
          f"{s['x_mm']} mm（推定 {d['xest']}）")
    st("ENABLE"), state(g, "IDLE"), st("MOVE 580 1 0.2")
    time.sleep(1.8)
    g.send("INV ESTOP")
    d = state(g, "FAULT", 1)
    check("MOVE の途中の ESTOP → FAULT。位置は忘れる", d["fault"] == "CMD" and d["sd"] == "0" and d["est"] == "0")
    st("RESET")

    # --- 位置を見ながら（端で止まる） ---
    for ke in (0, 0.4):
        off()
        setp(KE=ke)
        for v, way, x0 in ((4, "FWD", 262), (29, "FWD", 262), (29, "REV", 650)):
            off()
            st(f"DIR {way}")
            d, ls, s = go(x0, f"SPEED {v}", secs=10)
            x = float(s["x_mm"])
            ok = d["state"] == "OFF" and d["fault"] == "NONE" and any("EVT INV END" in t for t in ls) and s["hits"] == "0"
            check(f"KE={ke}：SPEED {v} {way} → 端の手前で止まる", ok and (x < hi + 10 if way == "FWD" else x > lo - 10),
                  f"{x:.1f} mm（範囲 {lo:.0f}〜{hi:.0f}）、{d['fault']}")
    st("DIR FWD")
    d, ls, s = go(270, "GOTO 640")
    check("GOTO 640", abs(float(s["x_mm"]) - 640) < 5 and any("ARRIVED" in t for t in ls), f"{s['x_mm']} mm")
    d, ls, s = go(270, "GOTO 640 BACK 2")
    check("GOTO：2 往復", abs(float(s["x_mm"]) - 270) < 5 and s["hits"] == "0", f"{s['x_mm']} mm")
    off(), st("ENABLE"), state(g, "IDLE")
    check("範囲の外の GOTO は断る", "out of range" in text("GOTO 670"))
    off(), st("PLACE 340"), time.sleep(0.2), st("ENABLE"), state(g, "IDLE"), st("GOTO 600")
    time.sleep(0.3)
    sim("JUMP 380")
    d = state(g, "FAULT", 2)
    check("レールの外の位置・飛びで止まる", d["fault"] in ("END", "POSJUMP") and d["sd"] == "0", d["fault"])

    # --- IGBT・ダイオードで電圧が 1.3 V 減るとき（V_DROP） ---
    off()
    sim("1"), sim("DROP 1.3")  # 1：壁に当たった回数も 0 に戻す
    d, ls, s = go(330, "MOVE 580 2 0.3")
    i0 = float(s["i_peak"])
    check("素子で 1.3 V 減っても、V_DROP = 0 のまま動く（電流は 1 A 前後）", abs(float(s["x_mm"]) - 580) < 25 and s["hits"] == "0" and 0.8 < i0 < 1.6,
          f"{s['x_mm']} mm、電流の最大 {s['i_peak']} A")
    off()
    setp(V_DROP=1.0)
    d, ls, s = go(330, "MOVE 580 2 0.3")
    check("V_DROP = 1.0：電流が増え、2.75 A 未満", abs(float(s["x_mm"]) - 580) < 15 and s["hits"] == "0" and i0 + 0.4 < float(s["i_peak"]) < 2.75,
          f"{s['x_mm']} mm、電流の最大 {s['i_peak']} A")
    for ke in (0.4, 0):
        off()
        setp(KE=ke)
        d, ls, s = go(270, "GOTO 640")
        check(f"V_DROP = 1.0、KE={ke}：GOTO 640", d["fault"] == "NONE" and abs(float(s["x_mm"]) - 640) < 5.5 and float(s["i_peak"]) < 2.75,
              f"{s['x_mm']} mm、電流の最大 {s['i_peak']} A、{d['fault']}")
    off()
    setp(V_DROP=1.5, KE=0.4)
    sim("1"), sim("DROP 0")
    st("PLACE 270"), time.sleep(0.25), st("ENABLE"), state(g, "IDLE"), st("GOTO 500")
    time.sleep(1.5)
    st("DISABLE")
    d = state(g, "OFF", 2)
    check("V_DROP が大きすぎて震えていても、DISABLE で 2 秒以内に SD = Low", d["state"] == "OFF" and d["sd"] == "0", f"{d['state']} {d['fault']}")
    off()
    setp(V_DROP=0)
    sim("DROP 0")

    # --- 重さ・推力・引っかかりを、試験用レールの計算値にした台車（操作アプリの「脱調の見込み」と同じ値） ---
    off()
    sim("CART 0.41 0.32 0.14 1.3 1"), sim("1")
    setp(HOLD_TIMEOUT=300)
    for acc, m, name, ok in ((0.5, 0.3, "加速 0.5：ついてくる", lambda e, x: abs(e) < 15), (4, 0.3, "加速 4：脱調する（57 mm 以上ずれる）", lambda e, x: abs(e) > 57),
                             (0.5, 0.1, "強さ 0.1：動き出さない", lambda e, x: abs(x - 330) < 3)):
        off()
        setp(ACC_OPEN=acc)
        d, ls, s = go(330, f"MOVE 580 2 {m}")
        x = float(s["x_mm"])
        check(f"計算値の台車、{name}", d["fault"] == "NONE" and ok(x - 580, x), f"{x:.1f} mm（目標 580）、計算 {s['step_us']} µs")
    off()
    setp(ACC_OPEN=0.5, HOLD_TIMEOUT=2000)

    # --- ホールセンサー（模擬）：校正 → 位置を見て動かす ---
    off()
    sim("0")
    def rate():  # 1 秒ごとの集計を 3 回分（切り替えた直後の 1 回は捨てる）
        time.sleep(1.1)
        n = len(g.lines)
        time.sleep(3.2)
        w = [kv(t) for t in g.lines[n:] if " 1s recv=" in t] or [{"recv": 0, "gap_max": 1e9}]
        return sum(int(x["recv"]) for x in w) / len(w), max(int(x["gap_max"]) for x in w) / 1000

    base, _ = rate()
    far("HALL CAL 1")
    k = kv(far("HALL GET"))
    rx, gap = rate()
    # 毎秒の回数は周りの Wi-Fi で大きく変わる（同じ条件で 400〜900 回）ので、読み取っていないときと比べる
    check("本物の入力の読み取り（6 個）が 0.5 ms 以内で、無線の回数が 8 割以上残り、途切れは 20 ms 未満",
          k["read"] == "1" and float(k["us"]) < 500 and rx > 0.8 * base > 0 and gap < 20, f"{k['us']} µs、毎秒 {base:.0f} → {rx:.0f} 回、途切れ 最大 {gap:.1f} ms")
    check("つながっていない入力では校正できない", far("HALL CAL 0").startswith("ERR"))
    sim("RAIL 687 57 228 1.07 1.2"), sim("CART 0.4 0.32 0.3 0 0"), sim("1"), far("SIM HALL 1")
    time.sleep(0.1)
    check("校正する前は使えない", "not calibrated" in far("HALL 1"))
    check("校正する前は、位置なし", st()["pos"] == "0")
    far("HALL WAVE 76")
    st("PLACE 330"), st("ENABLE"), state(g, "IDLE")
    far("HALL CAL 1")
    st("MOVE 380 1 0.2")
    state(g, "OFF", 12)
    r = far("HALL CAL 0")
    check("動かす距離が 1 波より短いと、校正を断る", "more than one wave" in r, r[:60])
    st("PLACE 330"), st("ENABLE"), state(g, "IDLE")
    far("HALL CAL 1")
    st("MOVE 460 1 0.2")
    state(g, "OFF", 12)
    r = far("HALL CAL 0")
    k = kv(r)
    real = (210, 190, 205, 185, 220, 195)  # src/cart/sim.cpp の H
    check("センサーなしで動かしながら、6 個を校正できる", "OK HALL" in r and all(abs(float(a) - b) < 12 for a, b in zip(k["h"].split(","), real)) and abs(float(k["moved"])) > 1.4, r[:150])
    r = far("HALL 1")
    time.sleep(0.1)
    check("使い始めても、置いた位置を教えるまでは位置なし", "on=1" in r and st()["pos"] == "0")
    d, ls, s = go(280, "GOTO 640 BACK 1")
    check("ホールセンサーで GOTO（1 往復）", d["fault"] == "NONE" and abs(float(s["x_mm"]) - 280) < 5 and s["hits"] == "0",
          f"台車 {s['x_mm']} mm、センサー {d['x']} mm、{d['fault']}")
    d, ls, s = go(270, "SPEED 6")
    check("ホールセンサーで SPEED 6 → 端の手前で止まる", d["fault"] == "NONE" and any("EVT INV END" in t for t in ls) and s["hits"] == "0", f"{s['x_mm']} mm {d['fault']}")
    k = kv(far("HALL GET"))
    check("読み取りの計算は 0.5 ms 以内（模擬の値で）", float(k["us"]) < 500, f"{k['us']} µs")
    st("PLACE 340"), time.sleep(0.25), st("ENABLE"), state(g, "IDLE"), st("GOTO 600"), st()
    time.sleep(0.5)
    d = st()
    check("地上の制御の計算は、平均 0.4 ms 以内", d["state"] == "GOTO" and 0 < int(d["ctrl_us"]) < 400, f"平均 {d['ctrl_us']} µs、最大 {d['ctrl_max_us']} µs")
    st("DISABLE"), state(g, "OFF", 6)
    st("PLACE 340"), time.sleep(0.25), st("ENABLE"), state(g, "IDLE"), st("GOTO 600")
    time.sleep(0.3)
    sim("HALL 0"), sim("0")
    d = state(g, "FAULT", 2)
    check("センサーの位置がなくなる → 止まる", d["state"] == "FAULT" and d["sd"] == "0", d["fault"])

    bad = [t for b in (g, c) for t in b.lines if "radio restarted" in t or " send_err=" in t and (kv(t)["stuck"], kv(t)["send_err"]) != ("0", "0")]
    check("この間、無線の送信が一度も固まらない", not bad, " / ".join(bad[:2]))

    # --- 片付け ---
    off()
    st("SIM 0")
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
