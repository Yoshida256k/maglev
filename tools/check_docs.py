"""文書の確認：リンク切れ、見出しへのリンク、なくなったファイルへの参照、大きくなりすぎた文書。約 1 秒

    python tools/check_docs.py            # --sizes で、文書ごとのおおよそのトークン数も出す
"""
import re
import subprocess
import sys
import unicodedata
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding="utf-8")
FILES = [f for f in subprocess.run(["git", "-c", "core.quotepath=off", "ls-files", "-co", "--exclude-standard"], cwd=ROOT, capture_output=True, encoding="utf-8").stdout.split("\n") if f and (ROOT / f).is_file()]
TEXT = (".md", ".py", ".mjs", ".js", ".cpp", ".h", ".tex", ".ini", ".yml", ".css", ".html", ".example")
LIMITS = {"CLAUDE.md": 1500}                 # 毎回自動で読まれるもの。フォルダの中の CLAUDE.md は 1200、ほかの文書は 6000
KEEP = ("docs/休み明けの手順書.md",)          # 人が順に読むので、分けない
tokens = lambda t: int(sum(ord(c) > 0x2000 for c in t) * 0.9 + sum(ord(c) <= 0x2000 for c in t) / 3.3)      # 目安。日本語は 1 文字 0.9
bad, notes = [], []


def body(md):
    """```…``` の中を消した本文"""
    return re.sub(r"```.*?```", "", md, flags=re.S)


def anchors(md):
    """GitHub が見出しに付ける名前"""
    out, seen = set(), {}
    for h in re.findall(r"^#{1,6} +(.+?) *$", body(md), re.M):
        h = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", h).replace("`", "").replace("*", "").strip().lower()
        s = "".join(c for c in h if c in " -_" or unicodedata.category(c)[0] in "LN" or unicodedata.category(c) == "Mn").replace(" ", "-")
        out.add(s if s not in seen else f"{s}-{seen[s]}")
        seen[s] = seen.get(s, 0) + 1
    return out


names = {Path(f).name for f in FILES}
for f in FILES:
    if not f.endswith(TEXT):
        continue
    text, here = (ROOT / f).read_text(encoding="utf-8", errors="replace"), Path(f).parent
    if f.endswith(".md"):
        for target in re.findall(r"\]\(<?([^)>\s]+)>?\)", body(text)):
            if re.match(r"[a-z]+:", target):
                continue
            path, _, tag = unquote(target).partition("#")
            p = (ROOT / here / path).resolve() if path else ROOT / f
            if not p.exists():
                bad.append(f"NG  リンク切れ：{f} → {target}")
            elif tag and p.suffix == ".md" and tag not in anchors(p.read_text(encoding="utf-8")):
                bad.append(f"NG  見出しがない：{f} → {target}")
        limit = LIMITS.get(f, 1200 if f.endswith("CLAUDE.md") else 6000)
        if tokens(text) > limit and f not in KEEP:
            notes.append(f"注意  大きい文書：{f}（約 {tokens(text)} トークン。目安 {limit}）。分けるか、短くする")
    # 文書やコメントに書いてある、フォルダ付きのファイル名
    code = re.sub(r"#include .*", "", text)
    for m in set(re.findall(r"(?<![\w/.:~<>{}*$%-])((?:[\w.\-]+/)+[\w.\-]+\.(?:md|py|mjs|js|cpp|h|tex|css|ini|json))(?![\w/])", code)):
        tail = m.split("/", 1)[1] if m.startswith(("./", "../")) else m
        while tail.startswith("../"):
            tail = tail[3:]
        if not any(x == tail or x.endswith("/" + tail) for x in FILES) and not re.search(r"node_modules|local\.ini|fw_version|before-cleanup|NNN_|^out/|^e\.g|^images/", tail) and Path(tail).name not in ("three.js",):
            if Path(tail).suffix in (".md", ".py", ".mjs", ".tex", ".ini") or Path(tail).name not in names:
                bad.append(f"NG  ないファイルを書いている：{f} → {m}")
if "--sizes" in sys.argv:
    for n, f in sorted(((tokens((ROOT / f).read_text(encoding="utf-8")), f) for f in FILES if f.endswith(".md")), reverse=True):
        print(f"{n:6d}  {f}")
print("\n".join(bad + notes))
print(f"{'OK' if not bad else '不合格'}  文書 {sum(f.endswith('.md') for f in FILES)} 個")
sys.exit(1 if bad else 0)
