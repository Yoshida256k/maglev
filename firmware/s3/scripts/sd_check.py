"""地上の SD が、書き込み中・リセット中・電源投入の瞬間などに一瞬でも High にならないかを自動で確かめる。約 3 分。

つなぐもの（どちらのボードも USB を抜いた状態で配線する。ゲートドライバーはつながない）:
    地上の D5（GPIO8）― 見張り役（Super Mini。既定は台車のボード）の GPIO4
    地上の GND         ― 見張り役の GND
    地上の D5 ― 10 kΩ ― GND（本番と同じ。付いていないと不合格になる）

使い方（firmware/s3 で。モニターは閉じておく）:
    pio run -e watch -t upload          # 見張り役のプログラムを書き込む
    python scripts/sd_check.py          # --no-manual で手で行う 2 項目を飛ばす。--manual-only でその 2 項目だけ
    pio run -e cart -t upload           # 終わったら、元のプログラムに戻す（通信用のボードを使ったなら -e bridge）

見張り役に台車と別のボードを使うときは、ports.local.ini に [env:watch] の custom_mac を書く。
"""
import argparse
import configparser
import os
import re
import subprocess
import sys
import time
from collections import defaultdict

from serial import SerialException

from serial_check import INI, Board, find_port

HERE = os.path.dirname(os.path.abspath(__file__))
LOW_MV = 800    # IR2302 が確実に Low とみなす上限（データシートの 0.8 V）
HIGH_MV = 2500  # IR2302 が確実に High とみなす下限
WAIT_HAND = 600  # 手で行うのを待つ時間 [秒]
NG, SKIP = [], []


def check(name, ok, detail=""):
    print(f"{'OK ' if ok else 'NG '} {name}  {detail}", flush=True)
    if not ok:
        NG.append(name)
    return ok


def ask(b, cmd, needle, secs=3):
    """cmd を送り、needle を含む返事を {項目: 値} で返す。返事がなければ、どの項目も "nan" """
    n, end = len(b.lines), time.time() + secs
    try:
        b.send(cmd)
    except (SerialException, OSError):
        time.sleep(0.5)
        return defaultdict(lambda: "nan")
    while time.time() < end:
        for t in b.lines[n:]:
            if needle in t:
                return defaultdict(lambda: "nan", re.findall(r"([A-Za-z_]+)=(\S+)", t))
        time.sleep(0.01)
    return defaultdict(lambda: "nan")


def num(d, k):
    return float(d[k])


class Rig:
    def __init__(self, ground_cfg, watch_cfg, log):
        def emit(name, text):
            if log:
                log.write(f"{time.strftime('%H:%M:%S')} {name:6s} | {text}\n")
                log.flush()
        self.cfg, self.emit = ground_cfg, emit
        self.w = Board("watch", watch_cfg.get("custom_mac", ""), watch_cfg.get("upload_port"), emit)
        self.g = None
        self.open_ground()

    def port(self):
        return self.cfg.get("upload_port") or find_port(self.cfg.get("custom_mac", ""))

    def open_ground(self, secs=20):
        end = time.time() + secs
        while time.time() < end:
            try:
                self.g = Board("ground", self.cfg.get("custom_mac", ""), self.cfg.get("upload_port"), self.emit)
                return True
            except (SerialException, OSError):
                time.sleep(0.3)
        return False

    def close_ground(self):
        if self.g:
            self.g.stop = True
            self.g.thread.join(1)
            self.g.ser.close()
            self.g = None

    def tool(self, *args, secs=30):
        """PlatformIO・esptool を動かす。Git Bash から呼ばれても動くよう、MSYS の印は外す。

        まれに書き込みが返ってこないことがあるので、secs 秒で打ち切る（子のプログラムごと止める）
        """
        env = {k: v for k, v in os.environ.items() if not k.startswith("MSYS") and k != "MINGW_PREFIX"}
        p = subprocess.Popen([sys.executable, "-m", *args], cwd=os.path.join(HERE, ".."), env=env,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            return p.wait(secs)
        except subprocess.TimeoutExpired:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            p.kill()
            p.wait()
            return f"{secs} 秒で打ち切り"

    def esptool(self, before, after):
        return self.tool("esptool", "--chip", "esp32s3", "--port", self.port() or "?", "--before", before,
                         "--after", after, "read-mac")

    def watch(self, cmd="GET"):
        return ask(self.w, f"W {cmd}", f"OK W {cmd.split()[0]}")

    def state(self, want, secs=6):
        end, d = time.time() + secs, defaultdict(lambda: "nan")
        while time.time() < end:
            d = ask(self.g, "INV STATUS", "OK INV state=", 1)
            if d["state"] == want:
                break
            time.sleep(0.05)
        return d["state"]

    def run_on(self):
        ask(self.g, "INV RESET", "OK INV state=")
        ask(self.g, "INV DISABLE", "OK INV state=")
        self.state("OFF")
        ask(self.g, "INV ENABLE", "OK INV state=")
        self.state("IDLE")
        ask(self.g, "INV RUN 100 0.3", "OK INV state=")
        time.sleep(0.4)
        return self.state("RUN") == "RUN" and self.watch()["level"] == "1"


def detail(d):
    return f"上がった回数 {d['rises']}、High の最長 {d['high_us']} µs、最大 {d['max_mv']} mV"


def stayed_low(name, d):
    """見張りの記録が、ずっと Low だったことを示しているか。返事がないときは不合格"""
    ok = (d["rises"] == "0" and d["isr_rises"] == "0" and d["high_us"] == "0" and d["level"] == "0"
          and num(d, "max_mv") < LOW_MV and num(d, "adc_n") > 1000)
    return check(name, ok, detail(d))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-manual", action="store_true", help="手で行う項目（RESET ボタン・USB の抜き差し）を飛ばす")
    ap.add_argument("--manual-only", nargs="?", const="all", choices=["all", "usb"], help="手で行う項目だけを確かめる。usb なら、USB の抜き差しだけ")
    ap.add_argument("--log", help="受け取った行を書き出すファイル")
    a = ap.parse_args()
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    try:
        r = Rig(cp["env:ground"], cp["env:watch" if cp.has_section("env:watch") else "env:cart"], open(a.log, "w", encoding="utf-8") if a.log else None)
    except SerialException as e:
        sys.exit(f"{e}。2 台とも USB でつながっているか、モニターが閉じているかを確かめる")
    if a.manual_only:
        if wiring(r):
            by_hand(r, a.manual_only == "all")
            if a.manual_only == "usb":
                SKIP.append("RESET ボタン")
        SKIP.append("自動の項目")
    else:
        run(r, not a.no_manual)
    for b in (r.g, r.w):
        if b:
            b.stop = True
            b.thread.join(1)
            b.ser.close()
    if SKIP:
        print("\n確かめていない項目: " + "、".join(SKIP))
    print("\n不合格: " + "、".join(NG) if NG else "\n合格（確かめた項目はすべて）" if SKIP else "\n合格")
    sys.exit(1 if NG else 0)


def wiring(r):
    # --- 配線：上がったときに気づけることを先に確かめる（ここが通らないと、後の「Low のまま」に意味がない） ---
    if not check("見張り役が動いている", r.watch()["level"] != "nan"):
        print("   → pio run -e watch -t upload で、見張り役のプログラムを書き込む")
        return False
    ask(r.g, "INV RESET", "OK INV state=")
    ask(r.g, "INV DISABLE", "OK INV state=")
    r.state("OFF")
    r.watch("RESET")
    ask(r.g, "INV ENABLE", "OK INV state=")
    time.sleep(0.3)
    d = r.watch()
    ok = check("配線：有効化すると High が見える", d["level"] == "1" and d["rises"] == "1" and num(d, "mv") > HIGH_MV,
               detail(d))
    ask(r.g, "INV DISABLE", "OK INV state=")
    r.state("OFF")
    d = r.watch()
    ok &= check("配線：無効化すると Low に戻る", d["level"] == "0" and num(d, "mv") < LOW_MV, f"{d['mv']} mV")
    if not ok:
        print("   → D5 と GPIO4、GND どうしの線を確かめる。ここが通るまで先へ進まない")
    return ok


def run(r, manual):
    if not wiring(r):
        return

    # --- 止める仕組み：High から Low に落ち、その後上がらない ---
    def stop_by(name, cmd, reboots, max_ms):
        if not check(f"{name}：始める前に運転中", r.run_on()):
            return
        r.watch("RESET")  # High の間に 0 に戻す。以後、上がった回数は 0 のはず
        t0 = time.time()
        cmd()
        while time.time() - t0 < 5 and r.watch()["level"] != "0":
            time.sleep(0.02)
        time.sleep(5 if reboots else 0.5)
        d = r.watch()
        ms = num(d, "high_us") / 1000
        check(f"{name}：Low に落ちて、その後も上がらない",
              d["level"] == "0" and d["rises"] == "0" and num(d, "mv") < LOW_MV and ms < max_ms,
              f"上がった回数 {d['rises']}、止まるまで {ms:.0f} ms 以内")
        if reboots:
            r.close_ground()
            check(f"{name}：再起動してつながる", r.open_ground())
            time.sleep(1)

    stop_by("非常停止", lambda: r.g.send("INV TEST ESTOP"), False, 300)
    stop_by("ポートを閉じる", lambda: r.close_ground(), False, 1500)
    if not r.g:
        r.open_ground()
        time.sleep(0.5)
    stop_by("プログラムの停止", lambda: r.g.send("INV TEST HANG"), True, 500)
    stop_by("異常終了", lambda: r.g.send("INV TEST PANIC"), True, 500)
    stop_by("再起動コマンド", lambda: r.g.send("reboot"), True, 500)

    # --- リセットと書き込み（ビルドは先に済ませ、見張る時間を短くする） ---
    if not check("地上のプログラムをビルドできた", r.tool("platformio", "run", "-e", "ground", secs=300) == 0):
        return
    ask(r.g, "INV DISABLE", "OK INV state=")
    r.state("OFF")
    r.close_ground()
    r.watch("RESET")
    rc = [r.esptool("default-reset", "hard-reset") for _ in range(5) if not time.sleep(1)]
    time.sleep(4)
    if check("USB からのリセット：5 回実行できた", rc == [0] * 5, str(rc)):
        stayed_low("USB からのリセット 5 回（書き込み待ちを含む）", r.watch())
    r.watch("RESET")
    rc = r.tool("platformio", "run", "-e", "ground", "-t", "upload", secs=90)
    time.sleep(4)
    if check("書き込みができた", rc == 0, "" if rc == 0 else str(rc)):
        stayed_low("書き込み（消去・書き込み・再起動）", r.watch())

    # --- 外付けの 10 kΩ：地上を書き込み待ち（ピンが浮く状態）にして、弱く引き上げてみる ---
    if check("地上を書き込み待ちにできた", r.esptool("default-reset", "no-reset") == 0):
        d = r.watch("PULL 1")
        r.watch("PULL 0")
        check("外付けの 10 kΩ が付いている", num(d, "mv") < 1200, f"弱く引き上げて {d['mv']} mV（なければ約 3000 mV）")
    r.esptool("no-reset", "hard-reset")
    time.sleep(3)

    if manual:
        by_hand(r)
    else:
        SKIP.extend(["RESET ボタン", "電源投入（USB の抜き差し）"])
    check("最後に、地上のプログラムが動いている", (r.g or r.open_ground()) and r.state("OFF") == "OFF")


def reset_button(r):
    r.watch("RESET")
    print("\n地上の RESET ボタンを、5 秒ずつ空けて 3 回押す", flush=True)
    n, count, last, end = len(r.g.lines), 0, None, time.time() + WAIT_HAND
    while time.time() < end and count < 3:
        for t in r.g.lines[n:]:
            if m := re.search(r"alive t=(\d+)s", t):
                if last is not None and int(m[1]) < last:   # 起動からの時間が戻った = 再起動した
                    count += 1
                    print(f"  {count} 回目を確認", flush=True)
                last = int(m[1])
        n = len(r.g.lines)
        time.sleep(0.1)
    if check("RESET ボタンを 3 回確認できた", count == 3, f"{count} 回"):
        stayed_low("RESET ボタン", r.watch())


def by_hand(r, button=True):
    """手で行うもの。押した・抜いたことは、地上の表示とポートから自分で見分ける"""
    if r.g or r.open_ground():
        r.state("OFF")
    if button:
        reset_button(r)
    r.close_ground()
    for i in range(3):
        r.watch("RESET")
        print(f"\n地上の USB を抜いて、3 秒待って挿す（{i + 1} / 3 回目）", flush=True)
        end, off = time.time() + WAIT_HAND, 0
        while time.time() < end and off < 1:   # 1 秒より短いのは、接触が揺れただけ。見張ったまま、待ち続ける
            while time.time() < end and r.port():
                time.sleep(0.1)
            gone = time.time()
            while time.time() < end and not r.port():
                time.sleep(0.1)
            off = time.time() - gone
        if not check("USB の抜き差しを確認できた", off >= 1 and bool(r.port()), f"{off:.1f} 秒間"):
            break
        time.sleep(4)
        if not stayed_low(f"電源投入 {i + 1} 回目", r.watch()):
            break
    if not r.g:
        check("手で行う項目の後も、地上のプログラムが動いている", (r.g or r.open_ground()) and r.state("OFF") == "OFF")


if __name__ == "__main__":
    main()
