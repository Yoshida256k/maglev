"""プログラムの版（Git の番号）を src/common/fw_version.h に書く。記録がどの版のものか、後で分かるようにするため。

プログラム（src・lib・platformio.ini）に、コミットしていない変更があれば、後ろに + を付ける。中身が変わったときだけ書くので、毎回ビルドし直しにはならない。
"""
import subprocess
from pathlib import Path

Import("env")  # noqa: F821  (PlatformIO が用意する)

here = Path(env["PROJECT_DIR"])  # noqa: F821


def git(*a):
    return subprocess.run(["git", *a], cwd=here, capture_output=True, text=True, timeout=20).stdout.strip()


try:
    ver = git("rev-parse", "--short=8", "HEAD") + ("+" if git("status", "--porcelain", "src", "lib", "platformio.ini") else "")
except Exception:  # Git がない PC でもビルドできるように
    ver = ""
text = f'// scripts/version.py が作る。Git には入れない\n#define FW_VERSION "{ver or "unknown"}"\n'
p = here / "src/common/fw_version.h"
if not p.exists() or p.read_text(encoding="utf-8") != text:
    p.write_text(text, encoding="utf-8")
