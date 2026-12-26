"""書き込み・モニターのポートを、USB のシリアル番号（= MAC アドレス）から自動で決める。

ESP32-S3 の内蔵 USB（USB-Serial/JTAG）は 2 台とも VID:PID が 303A:1001 になり、COM 番号は
挿し直すと変わることがある。シリアル番号は MAC なので、ports.local.ini の custom_mac で見分ける。
upload_port / monitor_port が書いてあればそちらを使う。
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
if mac:
    port = find_port(mac)
    name = env["PIOENV"]  # noqa: F821
    if port is None:
        print(f"[ports] {name}: MAC {mac} の機器が見つかりません（USB をつないでいるか確認）")
    else:
        if not env.GetProjectOption("upload_port", ""):  # noqa: F821
            env.Replace(UPLOAD_PORT=port)  # noqa: F821
        if not env.GetProjectOption("monitor_port", ""):  # noqa: F821
            env.Replace(MONITOR_PORT=port)  # noqa: F821
        print(f"[ports] {name}: MAC {mac} -> {port}")
