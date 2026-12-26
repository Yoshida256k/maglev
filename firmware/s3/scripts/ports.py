"""書き込み・モニターのポートを、USB のシリアル番号（= MAC アドレス）から自動で決める。

ESP32-S3 の内蔵 USB（USB-Serial/JTAG）は、どの台も VID:PID が 303A:1001 になり、COM 番号は
挿し直すと変わることがある。シリアル番号は MAC なので、ports.local.ini の custom_mac で見分ける。
upload_port / monitor_port が書いてあればそちらを使う。
見つからないときに PlatformIO に任せると、別の台に書き込むことがあるので、書き込みを止める。
"""
Import("env")  # noqa: F821  (PlatformIO が用意する)

from serial.tools import list_ports


def _norm(s):
    return "".join(ch for ch in (s or "").upper() if ch.isalnum())


def find_port(mac):
    want = _norm(mac)
    for p in list_ports.comports():
        if want and (want == _norm(p.serial_number) or want in _norm(p.hwid)):
            return p.device
    return None


mac = env.GetProjectOption("custom_mac", "")  # noqa: F821
name = env["PIOENV"]  # noqa: F821
fixed = env.GetProjectOption("upload_port", "")  # noqa: F821
port = find_port(mac)
if port:
    if not fixed:
        env.Replace(UPLOAD_PORT=port)  # noqa: F821
    if not env.GetProjectOption("monitor_port", ""):  # noqa: F821
        env.Replace(MONITOR_PORT=port)  # noqa: F821
    print(f"[ports] {name}: MAC {mac} -> {port}")
elif not fixed:
    why = f"MAC {mac} の機器が見つかりません（USB をつないでいるか確認）" if mac else "ports.local.ini に custom_mac がありません"
    print(f"[ports] {name}: {why}")
    if mac or sum(p.vid == 0x303A for p in list_ports.comports()) > 1:
        env.Replace(UPLOAD_PORT="not-found")  # noqa: F821  存在しない名前。書き込みだけが失敗する
