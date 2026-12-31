"""USB につないだ S3 の、今の状態を 1 台 1 行で出す。出力は入れない。dev.py の boards・flash・check boards が使う

    python tools/boards.py                    状態を見る（地上・台車・通信用）
    python tools/boards.py --idle             試験を始めてよいか（出力 OFF・異常なし・アプリが未接続）。だめなら理由を出し、終了コード 1
    python tools/boards.py --version ground   再起動させて、動いているプログラムの版を読む（書き込みの直後に使う）
"""
import argparse
import configparser
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "firmware/s3/scripts"))
from serial import SerialException
from serial_check import INI, Board

NAMES = {"ground": "地上", "cart": "台車", "bridge": "通信用"}
SHOW = ("state", "sd", "fault", "sim", "link", "vbus", "ibus", "chip_c")


def kv(line):
    return dict(re.findall(r"([A-Za-z_]+)=(\S+)", line or ""))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("roles", nargs="*", default=[])
    ap.add_argument("--idle", action="store_true")
    ap.add_argument("--version", action="store_true")
    a = ap.parse_args()
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    if not cp.read(INI, encoding="utf-8"):
        sys.exit("firmware/s3/ports.local.ini がない（ports.local.ini.example を写して、MAC を書く）")
    boards, bad = {}, []
    for role in a.roles or NAMES:
        env = f"env:{role}"
        try:
            boards[role] = Board(role, cp.get(env, "custom_mac", fallback=""), cp.get(env, "upload_port", fallback=None), lambda *_: None)
        except (SerialException, OSError) as e:
            why = "見つからない（USB がつながっていない）" if "見つからない" in str(e) else "ポートが使用中（アプリかモニターを閉じる）" if re.search("Permission|denied|アクセス", str(e)) else str(e)
            print(f"{NAMES[role]}：{why}")
            if role == "ground" or "使用中" in why:
                bad.append(f"{NAMES[role]}が{why}")
    time.sleep(0.3)
    if a.version:
        for role, b in boards.items():
            n = len(b.lines)
            b.send("reboot")
            line = b.wait(f"[{role}] version=", 12, n)
            print(f"{role} {line.split('=')[1] if line else '返事なし'}")
            bad += [] if line else [role]
    else:
        ask = {"ground": ("INV STATUS", "OK INV state="), "bridge": ("BLE", "OK BLE"), "cart": ("SIM GET", "SIM")}
        for role, b in boards.items():
            line = None
            for _ in range(3):
                n = len(b.lines)
                b.send(ask[role][0])
                line = line or b.wait(ask[role][1], 1.2, n)
            d = kv(line)
            if not line:
                print(f"{NAMES[role]}：返事なし"); bad.append(f"{NAMES[role]}の返事がない")
            elif role == "ground":
                print("地上：" + " ".join(f"{k}={d[k]}" for k in SHOW if k in d))
                if d.get("state") != "OFF" or d.get("sd") != "0":
                    bad.append(f"地上の出力が切れていない（state={d.get('state')} sd={d.get('sd')}）")
                if d.get("fault") not in ("NONE", "0", None):
                    bad.append(f"地上に異常が残っている（{d['fault']}。INV RESET で消える）")
                if d.get("link") == "1":
                    bad.append("操作アプリがつながっている（先に「切断」を押してもらう。勝手に切らない）")
            elif role == "bridge":
                print(f"通信用：conn={d.get('conn')} auth={d.get('auth')}")
                if d.get("conn") not in ("0", None):
                    bad.append("スマホか PC が Bluetooth でつながっている（先に「切断」を押してもらう。勝手に切らない）")
            else:
                print(f"台車：{line[:110]}")
    for b in boards.values():
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    if (a.idle or a.version) and bad:
        print("まだ始められない：" + "、".join(dict.fromkeys(bad)))
        sys.exit(1)


if __name__ == "__main__":
    main()
