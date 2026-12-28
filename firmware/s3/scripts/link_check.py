"""操作アプリの合図（INV BEAT）が途切れたら、減速して止まることと、無線の命令が台車に届くこと、無線のチャンネルを選べることを確かめる。約 50 秒。

台車のボードが走行を模擬する。使い方は rail_check.py と同じ（モニターは閉じ、インバーターはつながない）:
    python scripts/link_check.py
"""
import configparser
import re
import sys
import threading
import time

from inv_check import NG, ask, check, kv, state
from serial_check import INI, Board

LIMIT = 0.5  # LINK_TIMEOUT の既定 [秒]


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cp = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cp.read(INI, encoding="utf-8")
    g, c = (Board(n, cp[f"env:{n}"].get("custom_mac", ""), cp[f"env:{n}"].get("upload_port"), lambda *a: None)
            for n in ("ground", "cart"))
    time.sleep(0.5)
    st = lambda cmd="STATUS": kv(ask(g, f"INV {cmd}", "OK INV state="))
    beating, last, end = [False], [0.0], [False]

    def beater():
        while not end[0]:
            if beating[0]:
                g.send("INV BEAT")
                last[0] = time.time()
            time.sleep(0.1)

    threading.Thread(target=beater, daemon=True).start()

    def beat(on):
        beating[0] = on
        time.sleep(0.15)

    def ready():
        """合図を送りながら、台車を 330 mm に置いて IDLE にする"""
        beat(True)
        st("RESET"), st("DISABLE"), state(g, "OFF", 6)
        st("PLACE 330"), time.sleep(0.3)
        st("ENABLE")
        return state(g, "IDLE")

    # 前の試験の状態を消す
    g.send("INV BEAT 0")
    st("RESET"), st("DISABLE"), state(g, "OFF", 6)
    ask(g, "INV DEFAULTS", "OK INV DEFAULTS")
    ask(c, "SIM RAIL 687 57 228 1.07 1.2", "OK SIM"), ask(c, "SIM KE 0.4", "OK SIM"), ask(c, "SIM HALL 0", "OK SIM"), ask(c, "SIM 1", "OK SIM")
    st("SIM 1")
    check("最初は見張っていない", st()["link"] == "0")

    # 台車への命令（文字）：電波が乱れても全部届き、2 回実行されない
    for b in (g, c):
        b.send("ch 6")
    time.sleep(1.5)
    n, m = len(g.lines), len(c.lines)
    for _ in range(40):
        g.send("INV CART SIM GET")
        time.sleep(0.05)
    time.sleep(1.2)
    did, got = sum(t.startswith("OK SIM") for t in c.lines[m:]), sum(t.startswith("CART OK SIM") for t in g.lines[n:])
    count = lambda b, key: int(([t for t in b.lines if key in t] or [key + "0"])[-1].split(key)[1].split()[0])
    check("無線の命令が 40 回とも 1 回ずつ台車に届き、返事も戻る", did == got == 40,
          f"実行 {did}、返事 {got}。起動からの送り直し {count(g, 'text_retry=')}・{count(c, 'text_retry=')} 回、捨てた重複 {count(c, 'text_dup=')}・{count(g, 'text_dup=')} 回")
    # 届かないとき：台車だけ別のチャンネルに移す（約 2 秒で、自分で地上を探し始める）
    n = len(g.lines)
    c.send("ch 11")
    time.sleep(0.1)
    st("PLACE 330")
    t = g.wait("CART ERR not delivered", 3, n) or ""
    check("置いた位置が届かなければ、知らせる", "(PLACE 330" in t, t)
    end_ = time.time() + 12
    while time.time() < end_ and "OK SIM" not in ask(g, "INV CART SIM GET", "CART ", 0.5):   # つながり直すのを待つ
        time.sleep(0.2)
    st("ENABLE"), state(g, "IDLE")
    r = ask(g, "INV SPEED 0.5", "INV")
    check("届いていなければ、位置を見る走行は始めない", "ERR INV cart not ready (PLACE)" in r and st()["state"] == "IDLE", r[:60])
    st("PLACE 330"), time.sleep(0.5)
    r = ask(g, "INV SPEED 0.5", "INV")
    check("教え直せば、走り出せる", "state=SYNC" in r, r[:60])
    st("DISABLE"), state(g, "OFF", 6)

    # 無線のチャンネル：選び直す・決める。どちらも台車がついてくる
    def tune(cmd):
        n = len(g.lines)
        g.send(cmd)
        k = dict(re.findall(r"(\w+)=(\d+)", g.wait("EVT INV CHANNEL ch=", 3, n) or ""))
        time.sleep(0.4)
        return k, float(st()["age_ms"])

    k, age = tune("INV CHANNEL FIND")
    t = {x: int(k.get(f"t{x}", 0)) for x in ("1", "6", "11")}
    check("待ち時間が最も短いチャンネルを選び、台車もついてくる", min(t.values()) > 0 and k.get("ch") == min(t, key=t.get) and age < 20,
          f"{'・'.join(f'{x}：{v / 1000:.2f} ms' for x, v in t.items())} → {k.get('ch')}（位置の古さ {age} ms）")
    k, age = tune("INV SET CHANNEL 11")
    check("決めたチャンネルに、台車もついてくる", k.get("ch") == "11" and age < 20, f"{k.get('ch')}（{age} ms）")
    check("使わないチャンネルは断る", "ERR INV CHANNEL must be" in ask(g, "INV SET CHANNEL 3", "INV"))
    tune("INV SET CHANNEL 0")
    n = len(g.lines)
    g.send("INV CHANNEL FIND"), time.sleep(0.02), g.send("ch 6"), c.send("ch 6")
    time.sleep(1.8)
    k = kv(ask(g, "INV CHANNEL", "OK INV CHANNEL ch="))
    check("選んでいる途中でも、ch で決められる", (k["ch"], k["busy"]) == ("6", "0") and float(st()["age_ms"]) < 20 and not any("EVT INV CHANNEL" in x for x in g.lines[n:]), k["ch"])
    st("ENABLE"), state(g, "IDLE")
    r = [ask(g, f"INV {x}", "INV") for x in ("CHANNEL FIND", "SET CHANNEL 1")]
    check("出力が入っている間は、チャンネルを変えない", all("ERR INV disable first" in x for x in r) and kv(ask(g, "INV CHANNEL", "OK INV CHANNEL ch="))["ch"] == "6", " / ".join(r))
    st("DISABLE"), state(g, "OFF", 6)

    # 合図を送らない使い方（モニター・ほかの確認スクリプト）は変わらない
    st("ENABLE"), state(g, "IDLE"), st("RUN 10 0.05")
    time.sleep(1.5)
    check("合図を 1 回も送らなければ、途切れでは止まらない", st()["state"] == "RUN")
    st("DISABLE"), state(g, "OFF")

    d = ready()
    check("合図を送ると見張りが始まる", d["link"] == "1", f"link={d['link']}")

    cases = [("待機", None, "IDLE"), ("周波数で運転", "RUN 10 0.05", "RUN"), ("直流励磁", "DC 0 0.05 30", "DC"),
             ("センサーなしの移動", "MOVE 500 0.3 0.1 5", "MOVE"), ("位置決めの往復", "GOTO 500 BACK 20", "GOTO"),
             ("走行", "SPEED 0.5", "SYNC")]
    for name, cmd, want in cases:
        ready()
        if cmd:
            st(cmd)
        time.sleep(1.2)
        before = st()
        n = len(g.lines)
        beating[0] = False
        t = g.wait("EVT INV LINK LOST", 2, n)
        took = time.time() - last[0]
        # STATUS だけは送り続ける（合図の代わりにならないこと）
        d = state(g, "OFF", 6)
        ok = before["state"] == want and t and LIMIT - 0.05 < took < LIMIT + 0.25 and (d["state"], d["sd"], d["fault"]) == ("OFF", "0", "LINK")
        check(f"{name}：途切れたら止まって SD = Low", ok, f"{before['state']} → {took:.2f} 秒で検出 → {d['state']} sd={d['sd']} {d['fault']}")
        if want == "SYNC":
            n = len(g.lines)
            r = ask(g, "INV ENABLE", "no beat")  # 止まったことの知らせ（OK INV state=OFF）が先に届くことがあるので、断る返事を待つ
            sd = []
            for _ in range(8):
                sd.append(st()["sd"])
                time.sleep(0.05)
            check("合図が途切れたままでは、出力を入れられない", "ERR" in r and set(sd) == {"0"}, "" if r else " / ".join(x[:50] for x in g.lines[n:][:4]))
            beat(True)
            time.sleep(0.5)
            d = st()
            check("合図が戻っても、勝手に動き出さない", (d["state"], d["sd"], d["link"]) == ("OFF", "0", "1"), d["state"])

    # 減速して止まる（流さない）：走っている途中で切らし、壁に当たらず、SD = Low のときに止まっている
    ready()
    st("SPEED 4")
    time.sleep(0.25)
    beating[0] = False
    d = state(g, "OFF", 6)
    s = kv(ask(c, "SIM GET", "OK SIM"))
    check("走行中に途切れても、減速して止まり、端に当たらない", abs(float(d["v"])) < 0.05 and s["hits"] == "0", f"v={d['v']} m/s、{s['x_mm']} mm、壁 {s['hits']} 回")

    # 台車のセンサーの値（画面用）は、位置を見て走っている間も届く。台車への命令（INV CART）は断られるまま
    ready()
    st("SPEED 1")
    time.sleep(0.2)
    r = []
    for _ in range(4):
        r.append(kv(ask(g, "INV SENS", "OK INV SENS")))
        time.sleep(0.12)
    n = len(g.lines)
    g.send("INV CART HALL GET")
    d = st()
    check("走行中も、台車のセンサーの値が 0.25 秒以内の新しさで届く", d["state"] == "SYNC" and all(float(x["age_ms"]) < 250 for x in r) and r[-1]["hread"] == "1",
          f"{d['state']}、古さ {'・'.join(x['age_ms'] for x in r)} ms、IMU {'あり' if r[-1]['imu'] == '1' else 'なし'}")
    check("走行中は、台車への命令を断る", any("ERR INV stop first" in t for t in g.lines[n:]))

    ready()
    st("RUN 10 0.05")
    n = len(g.lines)
    for _ in range(4):
        beating[0] = False
        time.sleep(0.3)
        beat(True)
    check("0.4 秒ほどの途切れでは止まらない", st()["state"] == "RUN" and not any("LINK LOST" in t for t in g.lines[n:]))
    beating[0] = False
    time.sleep(0.1)
    st("DISABLE")
    d = state(g, "OFF")
    time.sleep(0.6)
    check("自分で止めた後の途切れは、異常として残さない", st()["fault"] == "NONE")
    beat(True)
    st("ENABLE"), state(g, "IDLE"), st("RUN 10 0.05")
    beating[0] = False
    time.sleep(0.15)
    g.send("INV BEAT 0")
    time.sleep(1)
    check("BEAT 0 で見張りをやめる", st()["state"] == "RUN" and st()["link"] == "0")

    st("DISABLE"), state(g, "OFF")
    st("SIM 0"), ask(c, "SIM 0", "OK SIM")
    end[0] = True
    for b in (g, c):
        b.stop = True
        b.thread.join(1)
        b.ser.close()
    print("\n合格" if not NG else f"\n不合格: {len(NG)} 件：" + "、".join(NG))
    sys.exit(1 if NG else 0)


if __name__ == "__main__":
    main()
