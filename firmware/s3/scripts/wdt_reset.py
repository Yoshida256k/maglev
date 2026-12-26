"""書き込みの後、ウォッチドッグでリセットしてプログラムを起動する（台車の Super Mini 用）。

この Super Mini は、esptool の RTS ピンでのリセット（hard-reset）だと書き込み待ちのまま止まる。
ウォッチドッグでリセットすると起動するが、リセットで USB がつなぎ直されるため、esptool は
ポートを見失ってエラーを返す。ここではそのエラーを無視する。
"""
Import("env")  # noqa: F821

import subprocess


def wdt_reset(source, target, env):
    port = env.subst("$UPLOAD_PORT")
    cmd = [env.subst("$PYTHONEXE"), "-m", "esptool", "--chip", "esp32s3", "--port", port,
           "--before", "no-reset", "--after", "watchdog-reset", "read-mac"]
    print(f"[wdt_reset] {port} をウォッチドッグでリセット")
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # 終了コードは見ない


env.AddPostAction("upload", wdt_reset)  # noqa: F821
