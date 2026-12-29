"""母線の電流・電圧の測定（INA226）の確認。約 20 秒。地上だけでよい。

    python scripts/ina_check.py            # INA226 がなくてもよい。決まった値を入れて、シャントごとの計算を確かめる
    python scripts/ina_check.py --real     # INA226 をつないだとき。測った値を 10 秒表示する

インバーターはつながない。設定は、終わったら元に戻す（保存はしない）。
操作アプリがつながっていると、設定と試験の命令は断られる（--real は使える）。先にアプリを切断しておく。
"""
import argparse
import configparser
import sys
import time

from inv_check import NG, ask, check, kv
from serial_check import INI, Board

NAMES = ("SHUNT_A", "R_INA", "I_BUS_CAL")


def status(g):
    return kv(ask(g, "INV STATUS", "OK INV state="))


def param(g, name):
    return float(ask(g, f"INV GET {name}", f"PRM {name}=").split("=")[1].split()[0])


def order(g, cmd):
    """設定・試験の命令。断られたら、その理由を返す（受け付けたら空）"""
    n, end = len(g.lines), time.time() + 2
    g.send(cmd)
    while time.time() < end:
        for t in g.lines[n:]:
            if t.startswith("ERR INV"):
                return t
            if t.startswith("OK " + " ".join(cmd.split()[:3])):
                return ""
        time.sleep(0.01)
    return "返事がない"


def must(g, cmd):
    why = order(g, cmd)
    if why:
        hint = "。操作アプリを切断してから、やり直す" if "other side" in why else ""
        sys.exit(f"中止: {cmd} が断られた（{why}）{hint}")


def restore(g, was):
    left = dict(was)
    for _ in range(20):
        left = {n: x for n, x in left.items() if order(g, f"INV SET {n} {x}")}
        if not left:
            return
        time.sleep(0.2)
    print("注意: 設定を元に戻せなかった:", left, "（保存はしていないので、地上を再起動すると戻る）")


def expect(shunt, own, cal, mv):
    """シャントの電圧 [mV] → 電流 [A]"""
    ext = 75 / shunt if shunt else 0
    r = ext * own / (ext + own) if ext and own else ext or own
    return mv / r * cal if r else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--real", action="store_true")
    a = ap.parse_args()
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    sec = cp["env:ground"]
    g = Board("ground", sec.get("custom_mac", ""), sec.get("upload_port"), lambda *_: None)
    time.sleep(0.5)
    was = None
    try:
        status(g)
        time.sleep(0.3)
        d = status(g)
        if a.real:
            check("INA226 が見つかる", d["ina"] == "1")
            for _ in range(20):
                time.sleep(0.5)
                d = status(g)
                print(f"  電流 {d['ibus']} A（最大 {d['ibus_max']}）、電圧 {d['vbus']} V、電力 {d['pbus']} W")
            if float(d["vbus"]) < 1:
                print("  電圧が 0 V：母線に電源が入っていない、VBUS が未接続、または VBUS が IN− とつながっている")
            return
        have = d["ina"] == "1"
        print("INA226:", "つながっている" if have else "つながっていない")
        if not have:
            check("INA226 がなければ ina=0 で、値は 0", all(float(d[k]) == 0 for k in ("ibus", "ibus_max", "vbus", "pbus")))
        was = {n: param(g, n) for n in NAMES}
        for shunt, own, cal, mv, v in ((50, 10, 1, 2.0, 24.0), (20, 10, 1, 2.0, 24.0), (10, 10, 1, 5.0, 12.5), (50, 0, 1, 3.0, 30.0),
                                       (0, 10, 1, 10.0, 24.0), (100, 10, 1.25, -2.0, 24.0), (0, 0, 1, 5.0, 24.0)):
            for n, x in zip(NAMES, (shunt, own, cal)):
                must(g, f"INV SET {n} {x}")
            must(g, f"INV TEST INA {mv} {v}")
            time.sleep(0.15)
            status(g)             # 前の設定の分を捨てる
            time.sleep(0.25)
            d, i = status(g), expect(shunt, own, cal, mv)
            ok = d["ina"] == "1" and abs(float(d["ibus"]) - i) < 0.002 + abs(i) * 1e-3 and abs(float(d["vbus"]) - v) < 0.01 and abs(float(d["pbus"]) - i * v) < 0.02 + abs(i * v) * 1e-3
            check(f"シャント {shunt} A・モジュール {own} mΩ・係数 {cal}：{mv} mV・{v} V", ok, f"{d['ibus']} A、{d['vbus']} V、{d['pbus']} W（計算 {i:.3f} A）")
        restore(g, was)
        was = None
        n0 = len(g.lines)
        g.send("INV SET SHUNT_A 501")
        time.sleep(0.3)
        check("範囲の外のシャントは断る", any("out of range" in x for x in g.lines[n0:]))
        time.sleep(3.2)
        if not have:
            check("値が届かなくなると ina=0 に戻る", status(g)["ina"] == "0")
        # 返事が長くなっても、1 行に収まるか（線の上限は 1024 文字）
        line = ask(g, "INV STATUS", "OK INV state=")
        check("状態の返事が、1 行の上限に収まる", len(line) < 900 and "pbus=" in line, f"{len(line)} 文字")
    finally:
        if was:
            restore(g, was)
        g.stop = True
        g.thread.join(1)
        g.ser.close()


if __name__ == "__main__":
    main()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：{'、'.join(NG)}")
    sys.exit(bool(NG))
