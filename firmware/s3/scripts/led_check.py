"""3 台の RGB LED が、状態に合った色を出しているか（約 20 秒）

    python scripts/led_check.py          # 色の決め方を、3 台の返事で確かめる
    python scripts/led_check.py --look   # 赤・緑・青を 1 秒ずつ点ける。目で見て、色が合っているかを確かめる

色は "LED" と送ると答える。LED が本当にその色で光っているかは、--look で人が見る。
通信用（bridge）のボードがなければ、その分は飛ばす。スマホはつながないでおく（つなぐと緑の点灯になる）。
インバーターはつながないこと（出力を有効にする）。
"""
import argparse
import configparser
import sys
import time

from inv_check import NG, ask, check, state
from serial_check import INI, Board


def led(b):
    return ask(b, "LED", "OK LED").replace("OK LED ", "").strip()


def expect(b, name, want, sec=4):
    """sec 秒のうちに want になるか"""
    end, got = time.time() + sec, ""
    while time.time() < end:
        got = led(b)
        if got == want:
            break
        time.sleep(0.1)
    check(f"{b.name}：{name}", got == want, got)


def look(boards):
    for b in boards:
        print(f"{b.name}：赤 → 緑 → 青")
        ask(b, "LED TEST", "OK LED")
        time.sleep(3.5)


def run(g, c, br):
    inv = lambda s: ask(g, f"INV {s}", "INV")
    g.send("INV BEAT 0")
    inv("RESET"), inv("DISABLE"), state(g, "OFF", 6), inv("SIM 0"), ask(c, "SIM 0", "OK SIM")
    time.sleep(0.5)
    expect(c, "地上とつながっている", "color=green blink=on")
    expect(g, "台車とつながっている", "color=green blink=on")
    g.send("INV BEAT")
    expect(g, "操作アプリの合図も届いている", "color=cyan blink=on", 0.4)
    g.send("INV BEAT 0")
    inv("SIM 1"), ask(c, "SIM 1", "OK SIM")
    expect(g, "模擬走行の設定", "color=purple blink=on")
    expect(c, "模擬走行の設定", "color=purple blink=on")
    inv("ENABLE"), state(g, "IDLE")
    expect(g, "出力中（SD = High）", "color=yellow blink=on")
    inv("ESTOP")
    expect(g, "異常で止まった", "color=red blink=fast")
    inv("RESET"), inv("SIM 0"), ask(c, "SIM 0", "OK SIM")
    expect(g, "解除した", "color=green blink=on")
    if br:
        br.send("LINK UART")
        expect(br, "スマホを待っている（地上とはつながっている）", "color=blue blink=slow", 5)
        br.send("LINK USB")  # 地上との線を抜いたのと同じ
        expect(br, "地上との線が切れている", "color=yellow blink=slow", 5)
        br.send("LINK UART")
        expect(br, "線が戻った", "color=blue blink=slow", 5)
    g.send("reboot")  # 地上がいない間、台車は探す
    expect(c, "地上を探している", "color=blue blink=slow")
    expect(c, "地上が戻った", "color=green blink=on", 12)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--look", action="store_true")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    boards = {}
    for n in ("ground", "cart", "bridge"):
        env = cp[f"env:{n}"] if f"env:{n}" in cp else {}
        try:
            boards[n] = Board(n, env.get("custom_mac", ""), env.get("upload_port"), lambda *_: None)
        except (Exception, SystemExit) as e:
            print(f"{n} は飛ばす（{e}）")
    time.sleep(0.5)
    print({n: led(b) for n, b in boards.items()})
    if a.look:
        look(boards.values())
    else:
        run(boards["ground"], boards["cart"], boards.get("bridge"))
    for b in boards.values():
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    if NG:
        sys.exit("不合格: " + "、".join(NG))
    if not a.look:
        print("\n合格")


if __name__ == "__main__":
    main()
