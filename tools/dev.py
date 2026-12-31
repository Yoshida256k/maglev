"""開発の入口。確認・書き込み・PR を、それぞれ 1 つの命令で行う。標準の Python だけで動く

    python tools/dev.py doctor                      必要なものがそろっているかを調べる
    python tools/dev.py check                       変えたファイルに要る確認を選び、並列に動かす（ボードには触らない）
    python tools/dev.py check app cad --all         確認を指定する：docs circuit app cad fw。--all は、その領域の確認を全部
    python tools/dev.py check boards --no-power     S3 の確認スクリプト。変えた所に合わせて選び、順に動かす
    python tools/dev.py check boards --no-power inv sync     動かすものを指定する
    python tools/dev.py boards                      3 台の今の状態
    python tools/dev.py flash ground cart bridge    ビルド・書き込み・動いている版の確認
    python tools/dev.py ship "題名" --body-file f   check に合格した中身だけを、push → PR → 手元でマージ → 後片付け
    python tools/dev.py published                   公開中の操作アプリが、main と同じか

合格した確認は 1 行、不合格は詳しく出す。全部の出力は .dev/logs/ に残る（Git の対象外）。
--no-power は「母線とゲートドライバーがつながっていない」と、その場で人に確かめたときだけ付ける。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEV, S3 = ROOT / ".dev", ROOT / "firmware/s3"
WIN = os.name == "nt"
VENV = ROOT / (".venv/Scripts/python.exe" if WIN else ".venv/bin/python")
PIO = Path.home() / (".platformio/penv/Scripts/pio.exe" if WIN else ".platformio/penv/bin/pio")
PAGES = "https://yoshida256k.github.io/maglev/"
# S3 のファイル → 要る確認スクリプト（firmware/s3/scripts の *_check.py）。上から順に、当てはまるものを全部足す
BOARD_TESTS = [
    (r"src/(ground/(inverter|pwm3|pwm_probe|params|main|console)|common/)|lib/|platformio.ini", ["inv", "vf", "sync", "link", "rail"]),
    (r"src/ground/(motion|openloop|course)", ["vf", "rail", "sync", "ring"]),
    (r"src/ground/radio|src/cart/main", ["sync", "link", "rail"]),
    (r"src/ground/sections", ["relay", "ring"]),
    (r"src/ground/rec", ["rec"]),
    (r"src/ground/ina", ["ina", "inv"]),
    (r"src/cart/(hall|adc|sim)", ["rail", "sync"]),
    (r"src/cart/imu", ["imu --sim"]),
    (r"src/common/status_led", ["led"]),
    (r"src/bridge/", ["ble"]),
]
BOARD_ORDER = ["inv", "vf", "sync", "link", "rail", "relay", "ring", "rec", "ina", "imu --sim", "led", "ble"]


def tool(name, *places):
    return shutil.which(name) or next((p for p in places if Path(p).exists()), None)


NODE = tool("node", "C:/Program Files/nodejs/node.exe")
GH = tool("gh", "C:/Program Files/GitHub CLI/gh.exe")
ENV = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8", "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD": "1"}
for k in ("MSYSTEM", "MSYSTEM_PREFIX", "MSYSTEM_CHOST", "SHELL", "TERM"):      # Git Bash の印が残っていると、pioarduino の準備が止まる
    ENV.pop(k, None)


def run(args, cwd=ROOT, **k):
    return subprocess.run([str(a) for a in args], cwd=cwd, env=ENV, capture_output=True, text=True, encoding="utf-8", errors="replace", **k)


def git(*args, ok=False):
    r = run(["git", "-c", "core.quotepath=off", *args])
    if r.returncode and not ok:
        sys.exit(f"git {' '.join(args)} に失敗：\n{r.stderr.strip()}")
    return r.stdout.strip()


def changed():
    """main と比べて変えたファイル（コミット済み・まだのもの・新しいもの）"""
    base = git("merge-base", "origin/main", "HEAD")
    return sorted({f for f in (git("diff", "--name-only", base) + "\n" + git("ls-files", "-o", "--exclude-standard")).split("\n") if f})


# ---------------- 確認 ----------------
class Job:
    def __init__(self, name, args, cwd=ROOT, secs=600, env=None):
        self.name, self.args, self.cwd, self.secs, self.env = name, [str(a) for a in args], cwd, secs, env or {}

    def run(self):
        log, t0 = DEV / "logs" / (re.sub(r"[^\w.-]+", "_", self.name) + ".txt"), time.time()
        log.parent.mkdir(parents=True, exist_ok=True)
        try:
            with open(log, "w", encoding="utf-8") as f:
                code = subprocess.run(self.args, cwd=self.cwd, env={**ENV, **self.env}, stdout=f, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, timeout=self.secs).returncode
        except subprocess.TimeoutExpired:
            code = f"{self.secs} 秒で終わらない"
        except FileNotFoundError as e:
            code = f"動かせない：{e}（python tools/dev.py doctor で調べる）"
        lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
        oks, ngs = sum(bool(re.match(r"OK\b", x)) for x in lines), [x for x in lines if re.match(r"\s*(NG\b|食い込み|注意)", x)]
        head = f"{'合格' if code == 0 else '不合格'}  {self.name}（{f'{oks} 項目、' if oks else ''}{time.time() - t0:.0f} 秒）"
        if code == 0:
            print(head, flush=True)
        else:                                      # 不合格の行と、最後の部分だけ
            tail = [x for x in lines[-18:] if x.strip() and x not in ngs and not re.match(r"OK\b", x)]
            print("\n".join([head + (f" 理由：{code}" if isinstance(code, str) else ""), *(f"    {x[:300]}" for x in ngs[:15] + tail), f"    全部の出力：{log.relative_to(ROOT).as_posix()}"]), flush=True)
        return code == 0


def app_base():
    """比べる元（origin/main の app/web）を .dev に取り出す"""
    sha = git("rev-parse", "--short=10", "origin/main:app/web")
    out = DEV / f"base_app_{sha}"
    if not out.exists():
        for old in DEV.glob("base_app_*"):
            shutil.rmtree(old)
        out.mkdir(parents=True)
        tar = out / "a.tar"
        git("archive", "-o", str(tar), "origin/main:app/web")
        shutil.unpack_archive(tar, out)
        tar.unlink()
    return out


def jobs_docs(files, full):
    return [Job("文書のリンク", [sys.executable, "tools/check_docs.py"])]


def jobs_circuit(files, full):
    return [Job("回路図（.tex と画像が合っているか）", [VENV, "circuit/build.py", "--check"])]


def jobs_app(files, full):
    j = [Job(f"走行の画面 {p}", [NODE, "tools/check_drive.mjs", "--part", p]) for p in ("usb", "view", "bt")]
    if full or any(f.startswith("app/web/") for f in files):
        j.append(Job("オシロの画面（main と同じ動きか）", [NODE, "tools/compare_app.mjs", app_base(), "app/web"]))
        j.append(Job("オフライン用の一覧と版（sw.js）", [sys.executable, "tools/dev.py", "_sw"]))
    return j


def jobs_cad(files, full):
    hit = lambda p: full or any(re.match(p, f) for f in files)
    j = []
    if hit(r"cad/(test_rail|common)/"):
        j += [Job("印刷する部品（形・張り出し・はめ合い）", [VENV, "cad/test_rail/disc_cart.py"]), Job("試験用レールの干渉", [VENV, "cad/test_rail/check_clearance.py", "--disc", "2"])]
    if hit(r"cad/(plan2_floor_drive|common)/"):
        j += [Job("本番の円のコースの干渉", [VENV, "check_clearance.py"], ROOT / "cad/plan2_floor_drive"), Job("本番の直線のレールの干渉", [VENV, "check_clearance_straight.py"], ROOT / "cad/plan2_floor_drive")]
    return j


def pio_job(name, where, env, *more):
    """ビルドの置き場所を環境ごとに分けるので、並列に動かせる。2 回目からは変えた所だけ"""
    return Job(name, [PIO, "run", "-d", where, "-e", env, "-j", "6", *more], secs=900, env={"PLATFORMIO_BUILD_DIR": str(DEV / "build" / f"{where.name}_{env}")})


def jobs_fw(files, full):
    hit = lambda p: full or any(re.match(p, f) for f in files)
    share = hit(r"firmware/s3/(src/common|lib|platformio\.ini|scripts/(ports|version)\.py)")
    j = [pio_job(f"S3 のビルド {e}", S3, e) for e in ("ground", "cart", "bridge", "watch") if share or hit(f"firmware/s3/src/{e}/")]
    rp = next((p for p in (ROOT / "firmware/rp2040", ROOT / "firmware") if (p / "platformio.ini").exists()), None)
    if rp and hit(r"firmware/(rp2040/)?(src/|platformio\.ini)"):
        j.append(pio_job("RP2040 のビルド", rp, "vccgnd_yd_rp2040"))
    return j


AREAS = {"docs": (jobs_docs, r".*"), "circuit": (jobs_circuit, r"circuit/"), "app": (jobs_app, r"app/web/|tools/.*\.mjs|tools/package"), "cad": (jobs_cad, r"cad/.*\.(py|txt)$"), "fw": (jobs_fw, r"firmware/")}


def tree():
    """今のファイル全部（コミット前のものも）の中身を表す番号。ふだんの index には触らない"""
    idx = DEV / "index"
    idx.parent.mkdir(exist_ok=True)
    env = {**ENV, "GIT_INDEX_FILE": str(idx)}
    for a in (["read-tree", "HEAD"], ["add", "-A"], ["write-tree"]):
        r = subprocess.run(["git", *a], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8")
        if r.returncode:
            return ""
    return r.stdout.strip()


def check(names, full):
    files, before = changed(), tree()
    picked = names or [a for a, (_, p) in AREAS.items() if a == "docs" or any(re.match(p, f) for f in files)]
    jobs = [j for a in picked for j in AREAS[a][0](files, full or bool(names))]
    print(f"変えたファイル {len(files)} 個。確認：{'、'.join(picked)}（{len(jobs)} 件）", flush=True)
    with ThreadPoolExecutor(5) as ex:
        res = list(ex.map(Job.run, jobs))
    print("全部合格" if all(res) else f"不合格 {res.count(False)} 件")
    if not names:                                  # ship が、この中身で合格したことを確かめるための記録
        (DEV / "passed.txt").write_text(before if all(res) and before == tree() else "", encoding="utf-8")
    if any(f.startswith("firmware/s3/src/") or f.startswith("firmware/s3/lib/") for f in files):
        print("S3 のプログラムが変わっている。ボードでの確認も要る：flash の後に check boards --no-power")
    return all(res)


def check_boards(names, no_power):
    if not no_power:
        sys.exit("止めた：この確認は、地上の SD を High にして PWM を出す。\n母線とゲートドライバーがつながっていないことを人に確かめてから、--no-power を付ける。\nつないだままの試験は docs/実機試験の進め方_AI向け.md に従う（この道具では動かさない）。")
    files = [f[len("firmware/s3/"):] for f in changed() if f.startswith("firmware/s3/")]
    pick = {t for p, ts in BOARD_TESTS for t in ts if any(re.match(p, f) for f in files)} if not names else {next((o for o in BOARD_ORDER if o.split()[0] == n), n) for n in names}
    todo = [t for t in BOARD_ORDER if t in pick] + sorted(pick - set(BOARD_ORDER))
    if not todo:
        print("S3 のプログラムは変わっていない。動かすものを指定する：" + " ".join(o.split()[0] for o in BOARD_ORDER))
        return True
    r = run([VENV, "tools/boards.py", "--idle"])
    print(r.stdout.strip())
    if r.returncode:
        return False
    res = [Job(f"ボード {t}", [VENV, f"scripts/{t.split()[0]}_check.py", *t.split()[1:]], S3).run() for t in todo]      # COM を使うので、1 つずつ
    print("全部合格" if all(res) else f"不合格 {res.count(False)} 件（FAULT RADIO だけなら、電波の具合。時間をおいてやり直す）")
    return all(res)


def check_sw():
    """app/web にあるファイルと sw.js の FILES が合っているか。中身を変えたら VERSION も上がっているか"""
    web, bad = ROOT / "app/web", []
    sw = (web / "sw.js").read_text(encoding="utf-8")
    listed = set(re.findall(r'"([^"]+)"', re.search(r"FILES = \[(.*?)\]", sw, re.S)[1])) - {"./"}
    have = {p.relative_to(web).as_posix() for p in web.rglob("*") if p.is_file()} - {"sw.js"}
    bad += [f"NG  sw.js の FILES にない：{f}" for f in sorted(have - listed)] + [f"NG  FILES にあるが、ファイルがない：{f}" for f in sorted(listed - have)]
    ver = lambda t: int(re.search(r'VERSION = PREFIX \+ "v(\d+)"', t)[1])
    if any(f.startswith("app/web/") for f in changed()) and ver(sw) <= ver(git("show", "origin/main:app/web/sw.js")):
        bad.append(f"NG  app/web を変えたのに、sw.js の VERSION が上がっていない（v{ver(sw)}）")
    print("\n".join(bad) or f"OK  v{ver(sw)}、{len(have)} 個")
    return not bad


# ---------------- ボード ----------------
def flash(envs):
    jobs = [pio_job(f"書き込み {e}", S3, e, "-t", "upload") for e in envs]
    with ThreadPoolExecutor(3) as ex:
        res = list(ex.map(Job.run, jobs))
    if not all(res):
        return False
    time.sleep(5)
    want = re.search(r'"(.*)"', (S3 / "src/common/fw_version.h").read_text(encoding="utf-8"))[1]
    r = run([VENV, "tools/boards.py", "--version", *[e for e in envs if e != "watch"]])
    got = dict(x.split(" ", 1) for x in r.stdout.strip().splitlines() if x.count(" ") == 1)
    for e in envs:
        if e != "watch":
            print(f"{'合格' if got.get(e) == want else '不合格'}  {e} で動いている版：{got.get(e, '返事なし')}（書き込んだ版 {want}）")
    return all(got.get(e) == want for e in envs if e != "watch")


# ---------------- PR・公開 ----------------
def ship(title, body_file):
    branch = git("branch", "--show-current")
    if branch in ("main", ""):
        sys.exit("main では使えない。先にブランチを作る：git switch -c <名前>")
    if git("status", "--porcelain"):
        sys.exit("コミットしていない変更がある：\n" + git("status", "--short"))
    who = run([GH, "auth", "status"])
    if "account Yoshida256k" not in who.stdout + who.stderr:
        sys.exit("gh のログイン先が Yoshida256k ではない。切り替えるかどうかを、ユーザーに確かめる")
    mails = set(git("log", "origin/main..HEAD", "--format=%ae%n%ce").split())
    if any(not m.endswith("@users.noreply.github.com") for m in mails):
        sys.exit("コミットの作者に、noreply でないメールアドレスがある。git config user.email を直して、コミットし直す")
    git("fetch", "-q", "origin")
    if git("rev-list", "--count", "HEAD..origin/main") != "0":
        sys.exit("main が進んでいる。git merge origin/main をして、確認からやり直す")
    passed = DEV / "passed.txt"                    # 同じ中身で check に合格していれば、繰り返さない。飛ばす方法は作らない
    if not (passed.exists() and passed.read_text(encoding="utf-8") == git("rev-parse", "HEAD^{tree}")) and not check([], False):
        sys.exit("確認に合格していないので、マージしない")
    git("push", "-q", "-u", "origin", branch)
    body = Path(body_file).read_text(encoding="utf-8") if body_file else git("log", "origin/main..HEAD", "--reverse", "--format=- %s")
    view = lambda k: run([GH, "pr", "view", branch, "--json", k, "-q", f".{k}"]).stdout.strip()
    if view("state") != "OPEN":
        r = run([GH, "pr", "create", "--base", "main", "--head", branch, "--title", title, "--body-file", "-"], input=body)
        if r.returncode:
            sys.exit("PR を作れない：" + r.stderr.strip())
    num, url = view("number"), view("url")
    git("switch", "-q", "main")
    git("pull", "-q", "--ff-only")
    git("merge", "-q", "--no-ff", f"origin/{branch}", "-m", f"Merge pull request #{num} from Yoshida256k/{branch}", "-m", title)
    if any(not m.endswith("@users.noreply.github.com") for m in git("log", "-1", "--format=%ae %ce").split()):
        git("reset", "-q", "--hard", "origin/main")       # まだ push していない、自分で作ったマージだけを取り消す
        sys.exit("マージの作者が noreply ではない。push せずに取り消した")
    git("push", "-q", "origin", "main")
    for _ in range(10):
        if run([GH, "pr", "view", num, "--json", "state", "-q", ".state"]).stdout.strip() == "MERGED":
            break
        time.sleep(2)
    else:
        print("注意：GitHub の表示が、まだ MERGED になっていない")
    git("fetch", "-q", "--prune")
    git("branch", "-q", "-d", branch)
    print(f"マージした：{url}  {git('log', '-1', '--format=%h')}")
    if git("diff", "--name-only", "HEAD^1", "HEAD", "--", "app/web"):
        print("操作アプリが変わった。公開の確認：python tools/dev.py published")
    return True


def published(secs=240):
    """main の app/web と、公開中のファイルを比べる。公開には 1〜2 分かかるので、同じになるまで待つ"""
    git("fetch", "-q", "origin")
    names = git("ls-tree", "-r", "--name-only", "origin/main:app/web").split("\n")
    want = {n: subprocess.run(["git", "show", f"origin/main:app/web/{n}"], cwd=ROOT, capture_output=True).stdout for n in names}

    def same(n):
        try:
            with urllib.request.urlopen(f"{PAGES}{n}?t={time.time()}", timeout=20) as r:
                return r.read().replace(b"\r\n", b"\n") == want[n].replace(b"\r\n", b"\n")
        except OSError:
            return False
    end = time.time() + secs
    while True:
        with ThreadPoolExecutor(8) as ex:
            diff = [n for n, ok in zip(names, ex.map(same, names)) if not ok]
        if not diff or time.time() > end:
            break
        time.sleep(10)
    print(f"公開中の {len(names)} 個は main と同じ" if not diff else f"違う {len(diff)} 個：{diff[:8]}\n公開が失敗していれば、やり直す：gh workflow run pages.yml（rerun は使わない）")
    return not diff


def doctor():
    chrome = tool("chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app")
    tex = tool("lualatex", Path(os.environ.get("APPDATA", "")) / "TinyTeX/bin/windows/lualatex.exe")
    has = lambda mod: VENV.exists() and run([VENV, "-c", f"import {mod}"]).returncode == 0
    rows = [
        ("Python の .venv", VENV.exists(), "python -m venv .venv"),
        ("CAD の部品（cadquery）", has("cadquery"), ".venv の python -m pip install -r cad/requirements.txt"),
        ("ボードの部品（pyserial・bleak）", has("serial, bleak"), ".venv の python -m pip install -r tools/requirements.txt"),
        ("回路図の部品（pypdfium2）", has("pypdfium2, PIL"), ".venv の python -m pip install pypdfium2 pillow"),
        ("lualatex（回路図）", bool(tex), "circuit/system/README.md の「準備」"),
        ("PlatformIO", PIO.exists(), "VS Code の拡張機能 PlatformIO IDE"),
        ("firmware/s3/ports.local.ini", (S3 / "ports.local.ini").exists(), "ports.local.ini.example を写して、各台の MAC を書く"),
        ("メンバーの STEP（cad/test_rail/parts）", (ROOT / "cad/test_rail/parts/zentai.step").exists(), "cad/test_rail/README.md の「作り直す方法」"),
        ("Node.js", bool(NODE), "https://nodejs.org/"),
        ("Chrome", bool(chrome), "https://www.google.com/chrome/"),
        ("playwright", (ROOT / "tools/node_modules/playwright").exists(), "tools で npm ci"),
        ("gh（ログイン済み）", bool(GH) and "account Yoshida256k" in (lambda r: r.stdout + r.stderr)(run([GH, "auth", "status"])), "gh auth login（アカウントは Yoshida256k）"),
        ("コミットのメールが noreply", git("config", "user.email", ok=True).endswith("@users.noreply.github.com"), "git config user.email <GitHub の noreply アドレス>"),
    ]
    for name, ok, how in rows:
        print(f"{'ある' if ok else 'ない'}  {name}" + ("" if ok else f"  → {how}"))
    return all(ok for _, ok, _ in rows)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["doctor", "check", "boards", "flash", "ship", "published", "_sw"])
    ap.add_argument("args", nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--no-power", action="store_true", help="母線とゲートドライバーがつながっていないと、人に確かめた")
    ap.add_argument("--body-file")
    a = ap.parse_intermixed_args()
    if a.cmd == "check" and "boards" in a.args:
        ok = check_boards([x for x in a.args if x != "boards"], a.no_power)
    elif a.cmd == "check":
        if bad := [x for x in a.args if x not in AREAS]:
            sys.exit(f"知らない確認：{bad}。使えるもの：{' '.join(AREAS)} boards")
        ok = check(a.args, a.all)
    elif a.cmd == "boards":
        r = run([VENV, "tools/boards.py", *a.args])
        print((r.stdout + r.stderr).strip())
        ok = r.returncode == 0
    elif a.cmd == "flash":
        if not a.args or (bad := [x for x in a.args if x not in ("ground", "cart", "bridge", "watch")]):
            sys.exit("書き込む先を指定する：ground cart bridge watch")
        ok = flash(a.args)
    elif a.cmd == "ship":
        if len(a.args) != 1:
            sys.exit('題名を 1 つ指定する：python tools/dev.py ship "題名"')
        ok = ship(a.args[0], a.body_file)
    else:
        ok = {"doctor": doctor, "published": published, "_sw": check_sw}[a.cmd]()
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
