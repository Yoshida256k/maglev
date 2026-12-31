"""回路図をビルドする：lualatex で PDF を作り、1 枚ずつ PNG にする

    python circuit/build.py                 # 全部
    python circuit/build.py system          # circuit/system だけ
    python circuit/build.py print           # 印刷用（A4・5 ページ）だけ
    python circuit/build.py --check         # 作り直さず、今の .tex と PDF・PNG が合っているかだけを調べる

LuaLaTeX（TeX Live か TinyTeX）と、pip の pypdfium2・pillow が要る。準備は circuit/system/README.md。
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
# フォルダ: (.tex の名前, PNG の名前（ページの順）, 解像度 [dpi])
DOCS = {
    "system": ("system_circuit", ["1_全体", "2_電源", "3_インバーター", "4_制御", "5_過電流保護", "6_コイルとリレー", "7_台車", "8_切り替えの瞬間", "9_コイルの配線"], 150),
}


def lualatex():
    exe = shutil.which("lualatex")
    if not exe and os.name == "nt":
        p = Path(os.environ["APPDATA"], "TinyTeX/bin/windows/lualatex.exe")   # TinyTeX の標準の場所
        exe = str(p) if p.exists() else None
    if not exe:
        sys.exit("lualatex が見つかりません。準備は circuit/system/README.md を見てください")
    return exe


def typeset(tex, cwd, out, job, prefix=""):
    """cwd の tex.tex を組み、out/job.pdf を作る"""
    r = subprocess.run([lualatex(), "-interaction=nonstopmode", "-halt-on-error", f"-output-directory={out}", f"-jobname={job}", rf"{prefix}\input{{{tex}.tex}}"],
                       cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    f = Path(out, f"{job}.log")
    log = f.read_text(encoding="utf-8", errors="replace") if f.exists() else r.stdout
    if r.returncode:
        i = log.find("\n!")
        sys.exit(f"{tex}.tex のビルドに失敗しました\n" + log[i:i + 1500])
    for line in log.splitlines():
        if "Missing character" in line or "Undefined" in line:
            print("注意:", line)


def build(folder):
    import pypdfium2 as pdfium
    tex, names, dpi = DOCS[folder]
    src = HERE / folder
    with tempfile.TemporaryDirectory() as tmp:           # .aux などを残さない
        typeset(tex, src, tmp, tex)
        shutil.copy(Path(tmp, f"{tex}.pdf"), src)
    pdf = pdfium.PdfDocument(src / f"{tex}.pdf")
    if len(pdf) != len(names):
        sys.exit(f"{tex}.pdf は {len(pdf)} ページですが、PNG の名前は {len(names)} 個です。DOCS を直してください")
    for page, name in zip(pdf, names):
        page.render(scale=dpi / 72).to_pil().save(src / f"{name}.png", optimize=True)
        print("wrote", f"{folder}/{name}.png")


def check_print(parts, layout):
    """印刷用の切り出し（\\piece）に、抜け・途中で切れた所・紙からのはみ出し・重なりがないか調べる。問題の一覧を返す"""
    from PIL import Image, ImageChops, ImageDraw
    bad, used, sheet = [], {}, None
    images = [p.render(scale=150 / 72).to_pil().convert("RGB") for p in parts]
    num = r"\{([\d.]+)\}"
    for line in layout.splitlines():
        if m := re.match(r"\\begin\{paper\}" + num * 3, line):
            sheet, placed = [float(v) for v in m.groups()], []
        if not (m := re.match(r"\s*\\piece" + num * 8, line)):
            continue
        x, y, n, left, top, right, bottom, k = [float(v) for v in m.groups()]
        n, box = int(n), tuple(int(v) for v in (left, top, right, bottom))
        im = images[n - 1]
        used.setdefault(n, []).append(box)
        w, h = [(b - a) * 25.4 / 150 * k for a, b in ((left, right), (top, bottom))]
        if x < 6.9 or y < 6.9 or x + w > sheet[0] - 6.9 or y + h > sheet[1] - 9:
            bad.append(f"{sheet[2]:.0f} ページ：図 {n} の {box} が余白（7 mm）かページ番号にかかる（右下 {x + w:.1f}, {y + h:.1f} mm）")
        for m2, a in placed:
            if x < a[2] - 0.3 and a[0] < x + w - 0.3 and y < a[3] - 0.3 and a[1] < y + h - 0.3:
                bad.append(f"{sheet[2]:.0f} ページ：図 {n} の {box} が図 {m2} の部品と重なる")
        placed.append((n, (x, y, x + w, y + h)))
        # 切り口に線や文字がかかっていないか（白か、基板の薄い地の色だけなら良い）
        c = im.crop(box).convert("L")
        for name, edge in (("左", (0, 0, 1, c.height)), ("右", (c.width - 1, 0, c.width, c.height)), ("上", (0, 0, c.width, 1)), ("下", (0, c.height - 1, c.width, c.height))):
            if c.crop(edge).getextrema()[0] < 200:
                bad.append(f"図 {n} の {box} の{name}の切り口に、線か文字がかかっている")
    for n, im in enumerate(images, 1):                   # どの切り出しにも入っていない線や文字
        left = im.copy()
        for b in used.get(n, []):
            ImageDraw.Draw(left).rectangle((b[0], b[1], b[2] - 1, b[3] - 1), fill="white")
        rest = ImageChops.difference(left, Image.new("RGB", im.size, "white")).convert("L").point(lambda v: 255 if v > 8 else 0).getbbox()
        if rest:
            bad.append(f"図 {n} の {rest} が、どこにも印刷されない")
    return bad


def build_print():
    """system_circuit.tex を印刷用に組み（parts.pdf）、system_circuit_print.tex で A4 の 5 ページに並べる"""
    import pypdfium2 as pdfium
    src, tex = HERE / "system", "system_circuit_print"
    with tempfile.TemporaryDirectory() as tmp:
        typeset("system_circuit", src, tmp, "parts", r"\def\PRINTMODE{}")
        shutil.copy(src / f"{tex}.tex", tmp)
        typeset(tex, tmp, tmp, tex)
        parts = pdfium.PdfDocument(Path(tmp, "parts.pdf"))
        bad = check_print(parts, (src / f"{tex}.tex").read_text(encoding="utf-8"))
        parts.close()
        shutil.copy(Path(tmp, f"{tex}.pdf"), src)
    pdf = pdfium.PdfDocument(src / f"{tex}.pdf")
    if len(pdf) != 5:
        bad.append(f"{len(pdf)} ページになった（5 ページのはず）")
    print("wrote", f"system/{tex}.pdf", [tuple(round(v * 25.4 / 72) for v in p.get_size()) for p in pdf])
    if bad:
        sys.exit(f"{tex}.tex の \\piece を直してください\n" + "\n".join(bad))


def check():
    """別の場所で作り、今の PDF・PNG と画素で比べる。印刷用は、日付の入る下の端を除く"""
    import pypdfium2 as pdfium
    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image, ImageChops
    global HERE
    here, bad = HERE, []
    differ = lambda a, b: a.size != b.size or ImageChops.difference(a.convert("RGB"), b.convert("RGB")).getbbox()
    pages = lambda p: [g.render(scale=100 / 72).to_pil() for g in pdfium.PdfDocument(p.read_bytes())]
    with tempfile.TemporaryDirectory() as tmp:
        HERE = Path(tmp)
        for f in DOCS:
            shutil.copytree(here / f, HERE / f)
        with ThreadPoolExecutor() as ex:
            list(ex.map(lambda f: build_print() if f == "print" else build(f), [*DOCS, "print"]))
        for f, (tex, names, _) in DOCS.items():
            for n in names:
                if differ(Image.open(here / f / f"{n}.png"), Image.open(HERE / f / f"{n}.png")):
                    bad.append(f"NG  {f}/{n}.png が .tex と合っていない")
            for i, (a, b) in enumerate(zip(pages(here / f / f"{tex}.pdf"), pages(HERE / f / f"{tex}.pdf")), 1):
                if differ(a, b):
                    bad.append(f"NG  {f}/{tex}.pdf の {i} ページが .tex と合っていない")
        cut = lambda im: im.crop((0, 0, im.width, im.height - int(9 / 25.4 * 100)))
        for i, (a, b) in enumerate(zip(pages(here / "system/system_circuit_print.pdf"), pages(HERE / "system/system_circuit_print.pdf")), 1):
            if differ(cut(a), cut(b)):
                bad.append(f"NG  system/system_circuit_print.pdf の {i} ページが .tex と合っていない")
    if bad:
        sys.exit("\n".join(bad) + "\npython circuit/build.py で作り直す")
    print("OK  PDF・PNG は .tex と合っている")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if "--check" in sys.argv:
        check()
        sys.exit()
    for f in sys.argv[1:] or [*DOCS, "print"]:
        build_print() if f == "print" else build(f)
