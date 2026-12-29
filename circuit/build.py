"""回路図をビルドする：lualatex で PDF を作り、1 枚ずつ PNG にする

    python circuit/build.py                 # 全部
    python circuit/build.py system          # circuit/system だけ

LuaLaTeX（TeX Live か TinyTeX）と、pip の pypdfium2・pillow が要る。準備は circuit/system/README.md。
"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
# フォルダ: (.tex の名前, PNG の名前（ページの順）, 解像度 [dpi])
DOCS = {
    "system": ("system_circuit", ["1_全体", "2_電源", "3_インバーター", "4_制御", "5_過電流保護", "6_コイルとリレー", "7_台車", "8_切り替えの瞬間", "9_コイルの配線"], 150),
    "inverter": ("inverter_circuit", ["inverter_circuit"], 300),
}


def lualatex():
    exe = shutil.which("lualatex")
    if not exe and os.name == "nt":
        p = Path(os.environ["APPDATA"], "TinyTeX/bin/windows/lualatex.exe")   # TinyTeX の標準の場所
        exe = str(p) if p.exists() else None
    if not exe:
        sys.exit("lualatex が見つかりません。準備は circuit/system/README.md を見てください")
    return exe


def build(folder):
    import pypdfium2 as pdfium
    tex, names, dpi = DOCS[folder]
    src = HERE / folder
    with tempfile.TemporaryDirectory() as tmp:           # .aux などを残さない
        r = subprocess.run([lualatex(), "-interaction=nonstopmode", "-halt-on-error", f"-output-directory={tmp}", f"{tex}.tex"],
                           cwd=src, capture_output=True, text=True, encoding="utf-8", errors="replace")
        log = Path(tmp, f"{tex}.log").read_text(encoding="utf-8", errors="replace") if Path(tmp, f"{tex}.log").exists() else r.stdout
        if r.returncode:
            i = log.find("\n!")
            sys.exit(f"{tex}.tex のビルドに失敗しました\n" + log[i:i + 1500])
        for line in log.splitlines():
            if "Missing character" in line or "Undefined" in line:
                print("注意:", line)
        shutil.copy(Path(tmp, f"{tex}.pdf"), src)
    pdf = pdfium.PdfDocument(src / f"{tex}.pdf")
    if len(pdf) != len(names):
        sys.exit(f"{tex}.pdf は {len(pdf)} ページですが、PNG の名前は {len(names)} 個です。DOCS を直してください")
    for page, name in zip(pdf, names):
        page.render(scale=dpi / 72).to_pil().save(src / f"{name}.png", optimize=True)
        print("wrote", f"{folder}/{name}.png")


if __name__ == "__main__":
    for f in sys.argv[1:] or DOCS:
        build(f)
