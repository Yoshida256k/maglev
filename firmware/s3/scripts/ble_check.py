"""通信用の S3 の Bluetooth を、この PC からつないで確かめる。約 1 分。

地上・台車・通信用の 3 台を USB でつなぎ、モニターとアプリを閉じて実行する（インバーターはつながない）:
    python -m pip install bleak            # 最初に 1 回（PlatformIO の penv に入れてもよい）
    python scripts/ble_check.py            # 地上と通信用が、線でつながっているとき
    python scripts/ble_check.py --relay    # 線がないとき。この PC が USB で間をつなぐ
"""
import argparse
import asyncio
import configparser
import sys
import threading
import time

from bleak import BleakClient, BleakScanner

from inv_check import NG, check, kv
from serial_check import INI, Board

SVC, RX, TX = (f"d717221{i}-1986-42ea-a468-e94b1ef72be9" for i in (2, 3, 4))


class App:
    """操作アプリの代わり"""

    def __init__(self, dev):
        self.lines, self.buf, self.beating, self.gone = [], b"", False, asyncio.Event()
        self.c = BleakClient(dev, disconnected_callback=lambda _: self.gone.set(), winrt={"use_cached_services": False})
        self.lock = asyncio.Lock()

    async def open(self, key):
        await self.c.connect()
        await self.c.start_notify(TX, self.got)
        if key:
            return await self.ask(f"KEY {key}", "KEY")

    async def open_again(self, key):
        self.beating = False
        return await self.ask(f"KEY {key}", "OK KEY")

    def got(self, _, d):
        self.buf += bytes(d)
        while b"\n" in self.buf:
            a, self.buf = self.buf.split(b"\n", 1)
            self.lines.append((time.perf_counter(), a.decode("utf-8", "replace")))

    async def send(self, s):
        async with self.lock:
            await self.c.write_gatt_char(RX, (s + "\n").encode(), response=False)

    async def ask(self, s, needle, secs=2.0):
        n = len(self.lines)
        await self.send(s)
        return await self.wait(needle, secs, n)

    async def wait(self, needle, secs, n=0):
        end = time.perf_counter() + secs
        while time.perf_counter() < end:
            for _, t in self.lines[n:]:
                if needle in t and not t.startswith("["):
                    return t
            await asyncio.sleep(0.003)
        return ""

    async def beat(self):
        while not self.gone.is_set():
            if self.beating:
                try:
                    await self.send("INV BEAT")
                except Exception:
                    return
            await asyncio.sleep(0.1)

    async def state(self, want, secs=6):
        end = time.perf_counter() + secs
        d = kv("")
        while time.perf_counter() < end:
            d = kv(await self.ask("INV STATUS", "OK INV state="))
            if d["state"] == want:
                break
            await asyncio.sleep(0.05)
        return d


async def find(secs=8):
    return await BleakScanner.find_device_by_filter(lambda d, a: SVC in a.service_uuids, timeout=secs)


async def run(g, c, b, relay):
    def usb(board, cmd, needle, secs=2):
        n = len(board.lines)
        board.send(cmd)
        return board.wait(needle, secs, n) or ""

    key = usb(b, "KEY", "OK KEY").split()[-1]
    check("暗証番号は 6 桁", len(key) == 6 and key.isdigit())   # 番号そのものは表示しない
    for x in ("INV BEAT 0", "INV RESET", "INV DISABLE", "INV SIM 1"):
        g.send(x)
        time.sleep(0.2)
    usb(g, "INV DEFAULTS", "OK INV DEFAULTS")
    usb(c, "SIM RAIL 687 57 228 1.07 1.2", "OK SIM"), usb(c, "SIM HALL 0", "OK SIM"), usb(c, "SIM 1", "OK SIM")

    dev = await find()
    if not check("見つかる", dev is not None):
        return
    # --- 暗証番号 ---
    a = App(dev)
    await a.open(None)
    r = await a.ask("INV STATUS", "ERR KEY")
    await asyncio.wait_for(a.gone.wait(), 5)
    check("暗証番号の前の命令は通さず、切る", "wrong" in r and not any("INV state" in t for _, t in a.lines), r)
    dev = await find()
    a = App(dev)
    r = await a.open("000000")
    await asyncio.wait_for(a.gone.wait(), 5)
    check("違う暗証番号は断って、切る", "ERR KEY wrong" in r, r)
    dev = await find()
    a = App(dev)
    r = await a.open(key)
    check("合う暗証番号でつながる", r == "OK KEY", r)
    check("地上とつながっていることが届く", "GROUND 1" in await a.wait("EVT BRIDGE GROUND 1", 4))
    await asyncio.sleep(0.5)
    check("つないでいる間は、ほかからは見えない", await find(4) is None)
    rs = [(t, int(x.split()[-1])) for t, x in a.lines if x.startswith("EVT BRIDGE RSSI")]   # ここまでで 4 秒以上たっている
    gaps = [q[0] - p[0] for p, q in zip(rs, rs[1:])]
    check("電波の強さが、1 秒ごとに届く", len(rs) >= 3 and all(0.7 < x < 1.4 for x in gaps) and all(-100 < v < -5 for _, v in rs), "・".join(str(v) for _, v in rs) + " dBm")

    # --- 中継 ---
    r = await a.ask("ID", "OK ID")
    check("ID は地上のものが返る", r == "OK ID MAGLEV-ground", r)
    n = len(a.lines)
    t0 = time.perf_counter()
    await a.ask("INV GET", "OK INV GET", 5)
    prm = [t for _, t in a.lines[n:] if t.startswith("PRM ") and "unit=" in t]
    check("パラメータの一覧が、欠けずに届く", len(prm) >= 40, f"{len(prm)} 行、{(time.perf_counter() - t0) * 1000:.0f} ms")
    for x in ("reboot", "ch 6", "INV TEST HANG"):
        r = await a.ask(x, "ERR BRIDGE")
        check(f"「{x}」は通さない", "not allowed" in r, r)
    r = await a.ask("INV SET " + "A" * 200, "ERR BRIDGE")
    check("長すぎる行は捨てる", "too long" in r, r)

    rtt = []
    asyncio.ensure_future(a.beat())
    a.beating = True
    for _ in range(100):
        t0 = time.perf_counter()
        if await a.ask("INV STATUS", "OK INV state="):
            rtt.append((time.perf_counter() - t0) * 1000)
        await asyncio.sleep(0.05)
    rtt.sort()
    check("状態の問い合わせが 100 回とも返り、ほとんどが 0.2 秒以内", len(rtt) == 100 and rtt[94] < 200,
          f"中央 {rtt[len(rtt) // 2]:.0f} ms、95 % {rtt[int(len(rtt) * .95)]:.0f} ms、最大 {rtt[-1]:.0f} ms、{usb(b, 'BLE', 'OK BLE')[7:]}")

    # --- 運転 ---
    async def go(secs=2):
        a.beating = True
        await asyncio.sleep(0.2)
        await a.ask("INV PLACE 300", "OK INV state=")
        await asyncio.sleep(0.3)
        await a.ask("INV ENABLE", "INV")
        await a.state("IDLE")
        await a.ask("INV GOTO 600 BACK 30", "INV")
        await asyncio.sleep(secs)
        d = await a.state("GOTO")
        if d["state"] != "GOTO":
            print("   往復していない:", d["state"], d["fault"])
        return d

    n = len(g.lines)
    d = await go(6)
    check("合図を送りながら、6 秒間 往復し続ける", d["state"] == "GOTO" and d["link"] == "1" and not any("LINK LOST" in t for t in g.lines[n:]), d["state"])
    t0 = time.perf_counter()
    r = await a.ask("INV ESTOP", "state=FAULT")
    check("非常停止が届く", "sd=0" in r, f"返事まで {(time.perf_counter() - t0) * 1000:.0f} ms")
    await a.ask("INV RESET", "state=OFF")

    if not relay:   # 線でつないだときだけ
        bad = int(usb(g, "UART", "OK UART").split("bad=")[1].split()[0])
        n = len(g.lines)
        for x in ("INV ESTOP", "INV ESTOP*00", "INV ESTOP*", "*"):   # 符号がない・違う
            b.send("RAW " + x)
        await asyncio.sleep(0.5)
        r = usb(g, "UART", "OK UART")
        check("化けた行は捨てる", f"bad={bad + 4} " in r and not any("FAULT" in t for t in g.lines[n:]), r)
        d = await go()
        r = usb(g, "INV SPEED 3", "ERR INV")
        check("Bluetooth で操作中は、USB から動かせない", "other side" in r and (await a.state("GOTO"))["state"] == "GOTO", r)
        usb(g, "INV BEAT", "ERR", 0.3)
        await asyncio.to_thread(g.pause, 1.5)
        d = await a.state("GOTO", 1)
        check("操作中に地上の USB が閉じられても、続ける", d["state"] == "GOTO" and d["link"] == "1", f"{d['state']} {d['fault']}")
        await asyncio.to_thread(g.resume)
        await asyncio.sleep(0.5)
        r = usb(g, "INV ESTOP", "state=FAULT")
        check("USB からの非常停止は、いつでも効く", "sd=0" in r)
        await a.ask("INV RESET", "state=OFF")
        await go()
        n = len(g.lines)
        t0 = time.perf_counter()
        b.send("LINK USB")   # 線を抜いたのと同じ（通信用が、地上へ送るのをやめる）
        ok = g.wait("state=OFF", 4, n)
        check("操作中に線が切れると、地上が止める", "fault=LINK" in (ok or ""), f"出力を切るまで {(time.perf_counter() - t0) * 1000:.0f} ms")
        check("線が切れたことを、アプリに知らせる", "GROUND 0" in await a.wait("EVT BRIDGE GROUND 0", 4))
        n2 = len(a.lines)
        b.send("LINK UART")
        check("線が戻ると、知らせる", "GROUND 1" in await a.wait("EVT BRIDGE GROUND 1", 4, n2))
        a.beating = False
        await asyncio.sleep(0.8)
        r = await a.ask("INV ENABLE", "ERR INV")
        check("合図がなければ、線からは動かせない", "no beat" in r, r)

    await go()
    n = len(g.lines)
    a.beating = False
    check("つながったまま合図が止まると、地上が止める", "LINK LOST" in (g.wait("EVT INV LINK LOST", 2, n) or "") and (await a.state("OFF"))["sd"] == "0")

    await go()
    n = len(g.lines)
    t0 = time.perf_counter()
    r = await a.open_again(key)
    ok = g.wait("state=STOPPING", 1, n)
    check("つながったまま画面を開き直すと、止める", r == "OK KEY" and bool(ok), f"{(time.perf_counter() - t0) * 1000:.0f} ms")
    await a.state("OFF")

    await go()
    n = len(g.lines)
    t0 = time.perf_counter()
    await a.send("BYE")
    ok = g.wait("state=STOPPING", 1, n)
    check("アプリで「切断」を押すと、すぐ止め始める", bool(ok), f"{(time.perf_counter() - t0) * 1000:.0f} ms")
    await asyncio.wait_for(a.gone.wait(), 5)
    dev = await find()
    a = App(dev)
    await a.open(key)
    asyncio.ensure_future(a.beat())

    await go()
    n = len(g.lines)
    t0 = time.perf_counter()
    await a.c.disconnect()
    ok = g.wait("state=OFF", 4, n) or usb(g, "INV STATUS", "state=OFF")
    check("Bluetooth が切れると、地上が止める", bool(ok), f"出力を切るまで {(time.perf_counter() - t0) * 1000:.0f} ms")
    # ブラウザーでアプリを開いていると、Windows が電波のつながりを離さず、探しても見つからないことがある。そのときは、さっきの相手につなぐ
    dev = await find() or dev
    a = App(dev)
    check("切れた後、つなぎ直せる", await a.open(key) == "OK KEY")
    d = await a.state("OFF")
    check("つなぎ直しても、勝手に動き出さない", d["state"] == "OFF" and d["sd"] == "0", f"state={d['state']} fault={d['fault']} sd={d['sd']}")
    if relay:
        relay.clear()
        check("地上との線が切れると、知らせる", "GROUND 0" in await a.wait("EVT BRIDGE GROUND 0", 5))
        return await a.c.disconnect()
    a.beating = False
    await asyncio.sleep(1)
    usb(g, "INV BEAT 0", "ERR", 0.2)
    usb(g, "INV ENABLE", "OK INV state=")
    n = len(b.lines)
    await a.c.disconnect()
    ok = b.wait("app disconnected", 8, n)
    await asyncio.sleep(0.5)
    r = usb(g, "INV STATUS", "OK INV state=")
    check("USB から操作している分は、Bluetooth が切れても止めない", bool(ok) and "state=IDLE" in r, kv(r)["state"])


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--relay", action="store_true")
    a = ap.parse_args()
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    on = threading.Event()
    boards = {}

    def emit(name, t):
        if not on.is_set():
            return
        if name == "ground":
            boards["bridge"].send("G< " + t)
        elif name == "bridge" and t.startswith("G> "):
            boards["ground"].send(t[3:])

    for n in ("bridge", "ground", "cart"):
        boards[n] = Board(n, cp[f"env:{n}"].get("custom_mac", ""), cp[f"env:{n}"].get("upload_port"), emit)
    time.sleep(0.5)
    b = boards["bridge"]
    if a.relay:
        b.send("LINK USB")
        time.sleep(0.2)
        on.set()
    try:
        asyncio.run(run(boards["ground"], boards["cart"], b, on if a.relay else None))
    except Exception as e:
        check("最後まで動く", False, repr(e))
    on.clear()
    b.send("LINK UART")
    for x in ("INV BEAT 0", "INV DISABLE", "INV SIM 0"):
        boards["ground"].send(x)
        time.sleep(0.2)
    boards["cart"].send("SIM 0")
    time.sleep(0.2)
    for x in boards.values():
        x.stop = True
        x.thread.join(1)
        x.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
