"""地上の 3 相 PWM（INV コマンド）を、チップ内部の読み戻し（INV PROBE）で確かめる。約 1 分。

使い方（firmware/s3 で。モニターは閉じておく。ゲートドライバー・インバーターはつながない）:
    python scripts/inv_check.py            # --log <ファイル> で受け取った行を残す
台車もつないでおく（割り込みの抜けは、無線を受けながら測る）。波形そのものはオシロで確かめる（README）。
"""
import argparse
import configparser
import re
import sys
import time
from collections import defaultdict

from serial_check import INI, Board, fields

NG = []


def check(name, ok, detail=""):
    print(f"{'OK ' if ok else 'NG '} {name}  {detail}", flush=True)
    if not ok:
        NG.append(name)
    return ok


def kv(line):
    """返事がない・項目がないときは "nan" にして、判定が不合格になるようにする"""
    return defaultdict(lambda: "nan", re.findall(r"([A-Za-z_]+)=(\S+)", line or ""))


def ask(b, cmd, needle="INV", secs=3):
    n = len(b.lines)
    b.send(cmd)
    end = time.time() + secs
    while time.time() < end:
        for t in b.lines[n:]:
            if needle in t and not t.startswith("[") and not t.startswith("EVT"):
                return t
        time.sleep(0.01)
    return ""


def state(b, want, secs=5):
    """STATUS を繰り返し、want の状態になるまで待つ"""
    end = time.time() + secs
    while time.time() < end:
        d = kv(ask(b, "INV STATUS", "OK INV state="))
        if d.get("state") == want:
            return d
        time.sleep(0.05)
    return d


def reopen(b, secs=12):
    """再起動でつなぎ直されるのを待つ"""
    end = time.time() + secs
    while time.time() < end:
        try:
            if ask(b, "INV STATUS", "OK INV state=", 1):
                return True
        except Exception:
            time.sleep(0.3)
    return False


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--log")
    a = ap.parse_args()
    log = open(a.log, "w", encoding="utf-8") if a.log else None

    def emit(name, text):
        if log:
            log.write(f"{time.strftime('%H:%M:%S')} {text}\n")
            log.flush()

    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    sec = cp["env:ground"]
    g = Board("ground", sec.get("custom_mac", ""), sec.get("upload_port"), emit)
    time.sleep(0.5)
    sec_c = cp["env:cart"]
    cart = Board("cart", sec_c.get("custom_mac", ""), sec_c.get("upload_port"), lambda *_: None)
    for b in (g, cart):
        b.send("ch 6")  # 2 台のチャンネルをそろえる（電源を入れ直すと 1 に戻るため）

    # --- 状態の移り変わりと、受け付けない指令 ---
    g.send("INV BEAT 0")   # 前に使っていたアプリの見張りが残っていれば、やめさせる
    ask(g, "INV RESET")
    ask(g, "INV DISABLE")
    d = state(g, "OFF")
    check("待機：OFF で SD = Low", d.get("state") == "OFF" and d["sd"] == "0")
    check("有効化の前の RUN を拒否", "ERR" in ask(g, "INV RUN 100 0.1", "ERR INV"))
    t = ask(g, "INV PROBE", "INV PROBE")
    check("OFF のとき U・V・W にパルスなし", "no pwm" in t, t)
    d = kv(ask(g, "INV ENABLE", "OK INV state="))
    check("有効化：充電中は PRECHARGE で SD = High", d.get("state") == "PRECHARGE" and d["sd"] == "1")
    d = state(g, "IDLE")
    check("充電のあと IDLE", d.get("state") == "IDLE")
    check("m = 0.31 を拒否", "ERR" in ask(g, "INV RUN 100 0.31", "ERR INV"))
    check("f = 2000 Hz を拒否", "ERR" in ask(g, "INV RUN 2000 0.1", "ERR INV"))
    d = kv(ask(g, "INV PROBE", "INV PROBE"))
    check("IDLE は全脚 50 %", all(abs(float(x) - 0.5) < 0.002 for x in d["mean"].split(","))
          and float(d["duty_min"]) > 0.48 and float(d["duty_max"]) < 0.52,
          f"平均 {d['mean']}  範囲 {d['duty_min']}〜{d['duty_max']}")

    # --- 波形（指令した m がそのまま出るよう、電流の制限をゆるめる。最後の再起動で元に戻る） ---
    for cmd in ("INV SET VDC 5", "INV SET RAMP_F_HZ_PER_S 200", "INV SET RAMP_M_PER_S 2"):
        check(cmd, "OK" in ask(g, cmd, " INV "))
    ask(g, "INV STATUS")
    for f, m in ((50, 0.1), (111, 0.3), (400, 0.3)):
        ask(g, f"INV RUN {f} {m}")
        end = time.time() + 8
        while time.time() < end:
            s = kv(ask(g, "INV STATUS", "OK INV state="))
            if float(s["f"]) == f and float(s["m"]) == m:
                break
            time.sleep(0.05)
        line = ask(g, "INV PROBE", "INV PROBE")
        d = kv(line)
        ms = [float(x) for x in d["m"].split(",")]
        check(f"{f} Hz・m {m}：キャリア 20 kHz", abs(float(d["fc"]) - 20000) < 10, d["fc"])
        check(f"{f} Hz・m {m}：周波数", abs(float(d["f"]) - f) < f * 0.005, d["f"])
        check(f"{f} Hz・m {m}：3 相の振幅", all(abs(x - m) < 0.005 for x in ms), d["m"])
        check(f"{f} Hz・m {m}：duty の範囲が 0.5 ± m/2", abs(float(d["duty_min"]) - 0.5 + m / 2) < 0.02
              and abs(float(d["duty_max"]) - 0.5 - m / 2) < 0.02, f"{d['duty_min']}〜{d['duty_max']}")
        check(f"{f} Hz・m {m}：V −120°・W +120°",
              abs(float(d["phV"]) + 120) < 1 and abs(float(d["phW"]) - 120) < 1, f"V {d['phV']}  W {d['phW']}")
        check(f"{f} Hz・m {m}：3 相のキャリアのずれ < 1 µs", float(d["skew_ns"]) < 1000,
              f"{d['skew_ns']} ns（読み取りの細かさ {d['sample_ns']} ns）")

    # --- 割り込みの処理時間と抜け（10 秒） ---
    ask(g, "INV STATUS")
    n = len(g.lines)
    time.sleep(10)
    d = kv(ask(g, "INV STATUS", "OK INV state="))
    rx = [fields(t) for t in g.lines[n:] if "] 1s " in t]
    rate = sum(x["recv"] for x in rx) / len(rx) if rx else 0
    check("測っている間、無線を受けている", rate > 500, f"毎秒 {rate:.0f}")
    # USB への表示（Arduino の HWCDC::write）が、同じコアの割り込みを最大 約 60 µs 止める。そのとき 1 回抜けるのは、
    # 値の更新が 50 µs 遅れるだけなので許す。続けて抜けないこと（間隔が 3 周期 = 150 µs 未満）は必ず確かめる
    check("割り込みがほぼ抜けない（10 秒に 3 回以内、続けては抜けない）", int(d["isr_miss"]) <= 3 and float(d["isr_gap_max_us"]) < 150 and float(d["isr_n"]) > 199000,
          f"{d['isr_n']} 回、処理 平均 {d['isr_avg_us']} / 最大 {d['isr_max_us']} µs、間隔の最大 {d['isr_gap_max_us']} µs")

    # --- 止め方 ---
    ask(g, "INV STOP")
    check("STOP → IDLE", state(g, "IDLE").get("state") == "IDLE")
    ask(g, "INV RUN 100 0.3")
    time.sleep(0.5)
    ask(g, "INV DISABLE")
    d = state(g, "OFF")
    check("運転中の DISABLE → OFF・SD = Low", d.get("state") == "OFF" and d["sd"] == "0")

    def running():
        ask(g, "INV ENABLE", "OK INV state=")
        state(g, "IDLE")
        ask(g, "INV RUN 100 0.3")
        time.sleep(0.5)
        return state(g, "RUN").get("sd") == "1"

    ok = running()
    t = ask(g, "INV TEST ESTOP", "TEST ESTOP")
    d = state(g, "FAULT")
    check("非常停止 → FAULT・SD = Low", ok and "sd 1->0" in t and d.get("sd") == "0" and d.get("fault") == "ESTOP", t)
    check("FAULT のままの RUN を拒否", "ERR" in ask(g, "INV RUN 100 0.1", "ERR INV"))
    check("FAULT のままの ENABLE を拒否", "ERR" in ask(g, "INV ENABLE", "ERR INV"))
    check("DISABLE では FAULT が解けない", kv(ask(g, "INV DISABLE", "OK INV state="))["state"] == "FAULT")
    check("RESET → OFF", kv(ask(g, "INV RESET", "OK INV state="))["state"] == "OFF")

    ok = running()
    g.stop = True
    g.thread.join(1)
    g.ser.close()  # アプリの終了と同じ：COM ポートを閉じる（ケーブルは抜かない）
    time.sleep(1.5)
    g = Board("ground", sec.get("custom_mac", ""), sec.get("upload_port"), emit)
    time.sleep(0.5)
    d = kv(ask(g, "INV STATUS", "OK INV state="))
    check("ポートを閉じると OFF・SD = Low", ok and d.get("state") == "OFF" and d["sd"] == "0" and d["fault"] == "USB")

    for what, want in (("HANG", ("loop_stop=1", "wdt=1")), ("PANIC", ("panic=1",))):
        ok = running()
        g.send(f"INV TEST {what}")
        time.sleep(1.5)
        up = reopen(g)
        crash = ask(g, "INV CRASH", "INV CRASH")
        d = kv(ask(g, "INV STATUS", "OK INV state="))
        check(f"{what}：止めて再起動し、OFF・SD = Low で始まる",
              ok and up and d.get("state") == "OFF" and d["sd"] == "0", d.get("state", ""))
        check(f"{what}：止めた直後の SD が Low", all(w in crash for w in want) and "sd_after_stop=low" in crash,
              crash)

    for b in (g, cart):
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件")
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
