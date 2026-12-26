"""2 台のシリアルを同時に開いて一定時間読み、エコーが返るかを確かめる（通信テスト用）。

使い方（firmware/s3 で）:
    python scripts/serial_check.py [秒数]          # 既定 12 秒
ポートは ports.local.ini の custom_mac から探す。pyserial が要る（PlatformIO の penv に入っている）。
"""
import configparser
import os
import sys
import threading
import time

from serial import Serial
from serial.tools import list_ports

HERE = os.path.dirname(os.path.abspath(__file__))
INI = os.path.join(HERE, "..", "ports.local.ini")


def norm(s):
    return "".join(c for c in (s or "").upper() if c.isalnum())


def find_port(mac):
    for p in list_ports.comports():
        if norm(mac) in (norm(p.serial_number), ) or norm(mac) in norm(p.hwid):
            return p.device
    return None


def boards():
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    out = {}
    for sec in cp.sections():
        if sec.startswith("env:"):
            name = sec[4:]
            port = cp[sec].get("upload_port") or find_port(cp[sec].get("custom_mac", ""))
            out[name] = port
    return out


def reader(name, ser, stop, log):
    buf = b""
    while not stop.is_set():
        data = ser.read(256)
        if data:
            buf += data
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                text = line.decode("utf-8", "replace").rstrip("\r")
                log.append((name, text))
                print(f"{time.strftime('%H:%M:%S')} {name:6s} | {text}", flush=True)


def main():
    secs = float(sys.argv[1]) if len(sys.argv) > 1 else 12
    found = boards()
    for name, port in found.items():
        print(f"{name}: {port or '見つからない'}")
    sers, threads, log, stop = {}, [], [], threading.Event()
    for name, port in found.items():
        if not port:
            continue
        s = Serial()
        s.port, s.baudrate, s.timeout = port, 115200, 0.1
        s.dtr = False  # 開いたときにリセットしないように
        s.rts = False
        s.open()
        sers[name] = s
        t = threading.Thread(target=reader, args=(name, s, stop, log), daemon=True)
        t.start()
        threads.append(t)
    time.sleep(2)
    for name, s in sers.items():
        s.write(f"hello {name}\n".encode())
    time.sleep(max(0, secs - 2))
    stop.set()
    for t in threads:
        t.join(1)
    print("\n=== 結果 ===")
    ok = True
    for name in sers:
        lines = [t for n, t in log if n == name]
        alive = sum("alive" in t for t in lines)
        echo = any(t == f"echo: hello {name}" for t in lines)
        print(f"{name}: 受信 {len(lines)} 行、alive {alive} 回、エコー {'OK' if echo else 'なし'}")
        ok &= alive > 0 and echo
    for s in sers.values():
        s.close()
    sys.exit(0 if ok and sers else 1)


if __name__ == "__main__":
    main()
