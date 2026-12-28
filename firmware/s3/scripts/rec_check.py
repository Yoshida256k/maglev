"""運転の記録（INV REC。rec.cpp）を、模擬走行で確かめる。約 50 秒。

台車のボードが走行を模擬する。使い方は rail_check.py と同じ（モニターは閉じ、インバーターはつながない）:
    python scripts/rec_check.py
"""
import base64
import configparser
import re
import struct
import sys
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board

FAST = struct.Struct("<Iff" + "hhhhh" + "HHHH" + "BB")   # rec.h の Fast
SLOW = struct.Struct("<I6HH3hfhH")                       # rec.h の Slow
NAMES = "t_us x aux v vref m mlim f theta age ctrl relay state flags".split()
SYNC, GOTO, MOVE, FAULT = 5, 6, 7, 10


def listing(g):
    n = len(g.lines)
    end = ask(g, "INV REC", "OK INV REC ver=")
    return [dict(re.findall(r"(\w+)=(\S+)", t)) for t in g.lines[n:] if t.startswith("REC RUN")], end


def read(g, run, what="GET", start=0, step=1, limit=10**9):
    """1 つの運転を読む。戻り値：行（dict か tuple）の並びと、返事の異常の数"""
    rows, at, bad = [], start, 0
    st = FAST if what == "GET" else SLOW
    while len(rows) < limit:
        n = len(g.lines)
        r = ask(g, f"INV REC {what} {run} {at} {min(400, limit - len(rows))}" + (f" {step}" if step > 1 else ""), "INV REC", 5)
        if not r.startswith("OK"):
            return rows, bad + 1
        got = 0
        for t in g.lines[n:]:
            m = re.match(r"REC (\d+) (\d+) (\d+) (\S+)$", t)
            if not m or int(m[1]) != run:
                continue
            b = base64.b64decode(m[4])
            if len(b) != int(m[3]) * 32 or int(m[2]) != at + got * step:
                bad += 1
            rows += [st.unpack_from(b, i) for i in range(0, len(b), 32)]
            got += int(m[3])
        if got != int(kv(r)["n"]):
            bad += 1
        if not got:
            break
        at += got * step
    return ([dict(zip(NAMES, r)) for r in rows] if what == "GET" else rows), bad


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    g, c = (Board(n, cp[f"env:{n}"].get("custom_mac", ""), cp[f"env:{n}"].get("upload_port"), lambda *a: None) for n in ("ground", "cart"))
    time.sleep(0.6)
    st = lambda s="STATUS": kv(ask(g, f"INV {s}", "OK INV state="))
    g.send("INV BEAT 0")
    st("RESET"), st("DISABLE"), state(g, "OFF", 6)
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    for s in ("SIM 0", "SIM RAIL 687 57 228 1.07 1.2", "SIM CART 0.3 0.3 0.16 1.3 1", "SIM 1"):
        ask(c, s, "OK SIM")
    ask(g, "INV SET V_DROP 1", "OK INV SET"), st("SIM 1"), st("PLACE 300"), time.sleep(0.5)

    # 1. 位置決めの往復：記録と STATUS が合う、抜けがない
    st("ENABLE"), state(g, "IDLE"), st("GOTO 600 BACK 2")
    seen = []
    for _ in range(12):
        seen.append(st())
        time.sleep(0.1)
    t = ask(g, "INV REC GET 1 0 1", "INV REC")
    check("動いている間は読めない", "ERR INV REC recording" in t, t)
    state(g, "OFF", 20)
    time.sleep(1.2)
    runs, end = listing(g)
    check("一覧に、プログラムの版と運転が出る", re.search(r"ver=[0-9a-f]{8}\+? ", end) and runs and runs[-1]["why"] == "NONE", f"{end[:40]}… {runs[-1] if runs else ''}")
    rid, n = int(runs[-1]["id"]), int(runs[-1]["n"])
    t0 = time.time()
    R, bad = read(g, rid)
    took = time.time() - t0
    check("全部読める", len(R) == n and not bad, f"{len(R)}/{n} 件、{took:.1f} 秒（{len(R) * 32 / took / 1000:.0f} KB/s）")
    dt = [b["t_us"] - a["t_us"] for a, b in zip(R, R[1:])]
    check("1 ms ごとで、抜けがない", len(R) > 3000 and max(dt) < 3000 and abs(sum(dt) / len(dt) - 1000) < 5, f"平均 {sum(dt) / len(dt):.0f} µs、最大 {max(dt)} µs")
    off = max(i for i, r in enumerate(R) if r["flags"] & 4)
    check("切れた後の 1 秒も残る", 900 < len(R) - off < 1100, f"{len(R) - off} ms")
    go = [r for r in R if r["state"] == GOTO]
    # STATUS で見た位置と速さが、記録の線の上にある
    err = max(min(abs(r["x"] - float(s["x"])) + abs(r["v"] - 1000 * float(s["v"])) / 20 for r in go) for s in seen if s["state"] == "GOTO")
    check("STATUS の位置・速さ・振幅と合う", err < 0.6, f"いちばん遠いもの {err:.2f}")
    check("目標・振幅・上限・電気角も残る", {round(r["aux"]) for r in go} == {300, 600} and max(abs(r["m"]) for r in go) > 1000 and all(abs(r["m"]) <= r["mlim"] + 40 for r in go) and len({r["theta"] >> 12 for r in go}) == 16,
          f"振幅の最大 {max(abs(r['m']) for r in go) / 32768:.3f}")
    # 速さを足し合わせると、位置の変化になる（時刻と単位の確認）
    a, b = go[200], go[1500]
    s = sum(r["v"] for r in go[200:1500]) * 1e-3
    check("速さを足すと、位置の変化になる", abs(s - (b["x"] - a["x"])) < 3, f"{s:.1f} mm と {b['x'] - a['x']:.1f} mm")
    D, bad = read(g, rid, step=5)
    i = 777 // 5
    check("5 ms ごとに間引くと、振幅は平均、位置は最後の値", not bad and len(D) == n // 5 and D[i]["t_us"] == R[i * 5 + 4]["t_us"] and D[i]["x"] == R[i * 5 + 4]["x"]
          and abs(D[i]["m"] - sum(r["m"] for r in R[i * 5:i * 5 + 5]) / 5) <= 1 and D[i]["age"] == max(r["age"] for r in R[i * 5:i * 5 + 5]), f"{len(D)} 件")
    W, bad = read(g, rid, "SENS")
    check("センサーの値が 0.1 秒ごとに残る", not bad and abs(len(W) - n / 100) < 4 and len(W[0]) == 14, f"{len(W)} 件")
    check("頼み方の間違いを断る", all("ERR INV REC" in ask(g, x, "INV REC") for x in ("INV REC GET 99999 0 1", f"INV REC GET {rid}", "INV REC GET 0 0 1", f"INV REC SENS {rid} 0 10 5", "INV REC PUT 1 1 1")))
    check("終わりより後ろは 0 件", kv(ask(g, f"INV REC GET {rid} {n} 10", "INV REC"))["n"] == "0")

    # 2. 異常で止まったとき：直前までと、理由が残る
    st("PLACE 300"), time.sleep(0.4), st("ENABLE"), state(g, "IDLE"), st("GOTO 600")
    time.sleep(0.7)
    ask(c, "SIM MUTE 400", "OK SIM")
    d = state(g, "FAULT")
    time.sleep(1.3)
    r2 = listing(g)[0][-1]
    F, bad = read(g, int(r2["id"]))
    k = next((i for i, r in enumerate(F) if r["state"] == FAULT), 0)
    # 20 ms を超えたら止まる。制御の間隔は最大 1.6 ms なので、直前の値は 18.4 ms より大きい
    check("異常の理由と、直前が残る", d["fault"] == "RADIO" and r2["why"] == "RADIO" and k > 500 and F[k - 1]["state"] == GOTO and F[k - 1]["age"] > 1800 and abs(F[k - 1]["v"]) > 50 and not bad,
          f"{r2['why']}、止まる直前 {F[k - 1]['v']} mm/s、無線の古さ {F[k - 1]['age'] / 100:.1f} ms")
    st("RESET")

    # 3. 非常停止を人が押したかどうか（estop_s）：試験の命令は数えない
    before = st()["estop_s"]
    ask(g, "INV TEST ESTOP", "INV TEST")
    time.sleep(0.1)
    check("INV TEST ESTOP は、人が押したとは数えない", st()["estop_s"] == before or abs(float(st()["estop_s"]) - float(before)) < 2, f"{before} → {st()['estop_s']}")

    # 4. 間を空けずに入れ直すと、別の運転になる
    st("RESET"), st("DISABLE"), state(g, "OFF")
    a = int(listing(g)[0][-1]["id"])
    for _ in range(3):
        st("ENABLE"), state(g, "IDLE"), st("DISABLE"), state(g, "OFF")
    time.sleep(1.2)
    runs, _ = listing(g)
    check("出力を入れるたびに、別の運転になる", int(runs[-1]["id"]) == a + 3 and all(10 < int(r["n"]) < 1200 for r in runs[-3:]), " ".join(r["n"] for r in runs[-3:]))
    check("前の運転も、まだ読める", len(read(g, rid, limit=50)[0]) == 50)

    st("SIM 0"), ask(c, "SIM 0", "OK SIM"), ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    for b in (g, c):
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(bool(NG))


if __name__ == "__main__":
    main()
