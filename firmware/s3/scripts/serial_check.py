"""2 台のシリアルを同時に開き、エコーと無線の片道テストの結果を確かめる。

使い方（firmware/s3 で。モニターは閉じておく）:
    python scripts/serial_check.py                          # 今のチャンネルで 10 秒
    python scripts/serial_check.py --secs 20 --channels 1,6,11
    python scripts/serial_check.py --secs 600 --log radio.log --quiet
    python scripts/serial_check.py --reboot                 # 片方ずつ再起動し、つながり直すかと、その後も命令を受け付けるかを見る（通信用もつないであれば一緒に）
ポートは ports.local.ini の custom_mac から探す。pyserial が要る（PlatformIO の penv に入っている）。
"""
import argparse
import configparser
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from serial import Serial, SerialException
from serial.tools import list_ports

HERE = os.path.dirname(os.path.abspath(__file__))
INI = os.path.join(HERE, "..", "ports.local.ini")


def norm(s):
    return "".join(c for c in (s or "").upper() if c.isalnum())


def find_port(mac):
    for p in list_ports.comports():
        if norm(mac) and (norm(mac) == norm(p.serial_number) or norm(mac) in norm(p.hwid)):
            return p.device
    return None


class Board:
    def __init__(self, name, mac, port, emit):
        self.name, self.mac, self.fixed, self.emit = name, mac, port, emit
        self.lines, self.stop, self.ser, self.paused = [], False, None, False
        self.lock = threading.Lock()
        self.open()
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def open(self):
        port = self.fixed or find_port(self.mac)
        if not port:
            raise SerialException(f"{self.name}: ポートが見つからない")
        s = Serial()
        s.port, s.baudrate, s.timeout, s.write_timeout = port, 115200, 0.1, 2
        s.dtr = s.rts = False  # 開いたときにリセットしないように
        s.open()
        self.ser = s

    def run(self):
        buf = b""
        while not self.stop:
            if self.paused:
                self.ser.close()
                time.sleep(0.05)
                continue
            try:
                buf += self.ser.read(self.ser.in_waiting or 1)  # 届いた分だけ、待たずに読む
            except (SerialException, OSError):  # 再起動で USB がつなぎ直された
                try:
                    self.ser.close()
                    time.sleep(0.5)
                    self.open()
                except (SerialException, OSError):
                    pass
                continue
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                text = line.decode("utf-8", "replace").rstrip("\r")
                self.lines.append(text)
                self.emit(self.name, text)

    def pause(self, secs):
        """COM ポートを閉じる（アプリの終了や、USB を抜いたときと同じ）。resume() で開き直す"""
        self.paused = True
        time.sleep(secs)

    def resume(self):
        self.paused = False   # 閉じたポートの読み取りは失敗するので、run() が開き直す
        time.sleep(1)

    def send(self, cmd):
        with self.lock:   # pyserial は、2 つのスレッドが同時に書くと失敗する
            self.ser.write((cmd + "\n").encode())

    def wait(self, needle, secs, start=0):
        end = time.time() + secs
        while time.time() < end:
            for t in self.lines[start:]:
                if needle in t:
                    return t
            time.sleep(0.05)
        return None


def reboot_while_sending(x, secs=2.5):
    """再起動の間も命令を送り続け、その後も受け付けるかを返す（送った命令が USB の受け口に残ると、受信が詰まる）"""
    x.send("reboot")
    end = time.time() + secs
    while time.time() < end:
        try:
            x.send("ID")
        except (SerialException, OSError):
            pass
        time.sleep(0.03)
    time.sleep(0.5)
    n = len(x.lines)
    try:
        x.send("ID")
    except (SerialException, OSError):
        return False
    return bool(x.wait("OK ID", 2, n))


def fields(line):
    return {k: int(v) for k, v in re.findall(r"([a-z_0-9>]+)=(-?\d+)", line)}


def measure(ground, cart, secs):
    """集計を 0 にして secs 秒待ち、(地上の集計, 台車の送信の合計) を返す"""
    g0 = len(ground.lines)
    ground.send("reset")
    ground.wait("stats reset", 2, g0)
    c0 = len(cart.lines)
    time.sleep(secs)
    g1, c1 = len(ground.lines), len(cart.lines)
    ground.send("stats")
    line = ground.wait("] total ", 3, g1)
    tx = [fields(t) for t in cart.lines[c0:c1] if "] tele " in t]
    return (fields(line) if line else None), {k: sum(d.get(k, 0) for d in tx)
                                              for k in ("sent", "skip", "send_err", "tx_fail", "stuck")}


def report(title, secs, g, tx):
    print(f"\n--- {title}（{secs:g} 秒）")
    if not g or not g["recv"]:
        print("受信なし")
        return False
    print(f"受信 {g['recv']}（毎秒 {g['recv'] / secs:.0f}）  取りこぼし {g['lost']}  重複 {g['dup']}")
    print(f"台車の送信 {tx['sent']}  見送り {tx['skip']}  送信エラー {tx['send_err']}  確認なし {tx['tx_fail']}  "
          f"通知なし {tx['stuck']}")
    print(f"片道の遅れ [ms]  平均 {g['lat_avg'] / 1000:.2f}  50% {g['lat_p50'] / 1000:.2f}  99% {g['lat_p99'] / 1000:.2f}  "
          f"99.9% {g['lat_p999'] / 1000:.2f}  最大 {g['lat_max'] / 1000:.2f}  最小 {g['lat_min'] / 1000:.2f}")
    print(f"受信の間隔  最大 {g['gap_max'] / 1000:.1f} ms  5ms超 {g['gap>5ms']} 回  10ms超 {g['gap>10ms']} 回  "
          f"20ms超 {g['gap>20ms']} 回  50ms超 {g['gap>50ms']} 回")
    return True


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--secs", type=float, default=10)
    ap.add_argument("--channels", default="", help="例: 1,6,11（省略時は今のまま）")
    ap.add_argument("--log", help="受け取った行をすべて書き出すファイル")
    ap.add_argument("--quiet", action="store_true", help="結果だけ表示する")
    ap.add_argument("--reboot", action="store_true", help="片方ずつ再起動し、つながり直すかを見る")
    a = ap.parse_args()

    log = open(a.log, "w", encoding="utf-8") if a.log else None
    lock = threading.Lock()

    def emit(name, text):
        with lock:
            line = f"{time.strftime('%H:%M:%S')} {name:6s} | {text}"
            if log:
                log.write(line + "\n")
                log.flush()
            if not a.quiet:
                print(line, flush=True)

    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    b = {}
    for name in ("ground", "cart"):
        sec = cp[f"env:{name}"]
        b[name] = Board(name, sec.get("custom_mac", ""), sec.get("upload_port"), emit)
        print(f"{name}: {b[name].ser.port}")
    ground, cart = b["ground"], b["cart"]

    ok = True
    for x in b.values():
        x.send(f"hello {x.name}")
    for x in b.values():
        e = x.wait(f"echo: hello {x.name}", 3)
        print(f"{x.name}: エコー {'OK' if e else 'なし'}")
        ok &= bool(e)

    if a.reboot:
        for x, y in ((cart, ground), (ground, cart)):
            x.send("reboot")
            time.sleep(1)
            n, t0 = len(ground.lines), time.time()
            back = False
            while time.time() - t0 < 15 and not back:
                time.sleep(0.2)
                back = any("] 1s " in t and fields(t)["recv"] > 500 and fields(t)["lat_n"] > 0
                           for t in ground.lines[n:])
            print(f"{x.name} の再起動: " + (f"{time.time() - t0 + 1:.0f} 秒でつながり直した" if back else "つながり直さない"))
            ok &= back
        sec = cp["env:bridge"] if cp.has_section("env:bridge") else {}
        if sec.get("upload_port") or find_port(sec.get("custom_mac", "")):
            b["bridge"] = Board("bridge", sec.get("custom_mac", ""), sec.get("upload_port"), emit)

        def times(x):
            n = 0
            while n < 3 and reboot_while_sending(x):
                n += 1
            return n

        with ThreadPoolExecutor() as ex:   # USB は別々なので、同時に調べる
            done = dict(zip(b, ex.map(times, b.values())))
        for name, n in done.items():
            print(f"{name} の再起動の間も命令を送る: {'3 回とも、その後も受け付ける' if n == 3 else f'{n + 1} 回目で受け付けなくなった'}")
        if min(done.values()) < 3:
            print("戻し方: esptool --port <ポート> --before usb-reset --after hard-reset chip-id\n\n不合格", flush=True)
            os._exit(1)   # 書き込みが詰まったポートは、閉じるのにも時間がかかる
        time.sleep(5)   # 無線のつながり直しと時計合わせを待つ

    for ch in [c for c in a.channels.split(",") if c] or [None]:
        if ch:
            for x in b.values():
                x.send(f"ch {ch}")
            time.sleep(2.5)  # つながり直しと時計合わせを待つ
        g, tx = measure(ground, cart, a.secs)
        ok &= report(f"チャンネル {ch}" if ch else "今のチャンネル", a.secs, g, tx)

    for x in b.values():
        x.stop = True
        x.thread.join(1)
        x.ser.close()
    print("\n合格" if ok else "\n不合格")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
