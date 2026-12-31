"""地上の制御の計算時間と、PWM の割り込みの遅れ・抜けを測る。約 30 秒。合否は出さない（変更の前と後で比べる）。

使い方（firmware/s3 で。モニターとアプリは閉じておく。ゲートドライバー・インバーターはつながない。出力の信号は本当に出る）:
    python scripts/load_report.py
基準の値は docs/確かめ方.md の「制御の負荷」。
"""
import configparser
import sys
import time

from inv_check import ask, kv, state
from serial_check import INI, Board

SHOW = ("ctrl_us", "ctrl_max_us", "isr_avg_us", "isr_max_us", "isr_gap_max_us", "rssi", "gap_ms", "chip_c")


def sample(g, tag, secs):
    rows, end = [], time.time() + secs
    while time.time() < end:
        rows.append(kv(ask(g, "INV STATUS", "OK INV state=")))
        time.sleep(0.2)
    rows = [r for r in rows[2:] if "state" in r]                       # 最初の 2 回は、前の区間の値が混ざる
    print(f"{tag}（{rows[-1]['state'] if rows else '返事なし'}、{len(rows)} 回）")
    for k in SHOW:
        v = [float(r[k]) for r in rows if k in r]
        if v:
            print(f"  {k:15s} 平均 {sum(v) / len(v):8.2f}  最大 {max(v):8.2f}")
    print(f"  割り込みの抜け   {sum(int(r['isr_miss']) for r in rows if 'isr_miss' in r)} 回 / {sum(int(r['isr_n']) for r in rows if 'isr_n' in r)} 回")


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    g = Board("ground", cp["env:ground"].get("custom_mac", ""), cp["env:ground"].get("upload_port"), lambda *_: None)
    time.sleep(0.5)
    try:
        sample(g, "待機", 10)
        ask(g, "INV ENABLE")
        if state(g, "IDLE").get("state") != "IDLE":
            sys.exit("出力を有効にできない（非常停止・異常・アプリの接続を確かめる）")
        ask(g, "INV RUN 100 0.1 200")
        time.sleep(1.5)
        sample(g, "周波数で回している間", 15)
    finally:
        g.send("INV DISABLE")
        time.sleep(1.5)
        g.stop = True
        g.thread.join(1)
        g.ser.close()


if __name__ == "__main__":
    main()
