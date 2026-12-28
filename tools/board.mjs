// 本物のボードと、USB でやり取りする：{ write(文字), onData(文字), close() }。check_drive.mjs と bench.mjs が使う
//   Node.js だけでは COM ポートを開けないので、PlatformIO に付いてくる Python（pyserial）に中継ぎをさせる
//   どの COM かは、firmware/s3/ports.local.ini の MAC から探す
import { spawn } from "child_process";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export function realBoard(role) {
  const py = path.join(os.homedir(), ".platformio/penv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const code = `
import sys, threading, configparser
sys.path.insert(0, "scripts")
from serial import Serial
from serial_check import INI, find_port
cp = configparser.ConfigParser(inline_comment_prefixes=(";",)); cp.read(INI, encoding="utf-8")
s = Serial(); s.port = find_port(cp["env:${role}"]["custom_mac"]); s.baudrate = 115200; s.timeout = 0.02; s.dtr = s.rts = False; s.open()
def out():
    while True:
        b = s.read(s.in_waiting or 1)
        if b: sys.stdout.buffer.write(b); sys.stdout.buffer.flush()
threading.Thread(target=out, daemon=True).start()
while True:
    b = sys.stdin.buffer.readline()
    if not b: break
    s.write(b)
`;
  const p = spawn(py, ["-u", "-c", code], { cwd: path.join(ROOT, "firmware/s3"), stdio: ["pipe", "pipe", "inherit"] });
  const b = { onData: () => {}, write: (t) => p.stdin.write(t), close: () => new Promise((r) => { p.on("close", r); p.stdin.end(); }) };
  p.stdout.setEncoding("utf8").on("data", (t) => b.onData(t));
  return b;
}
