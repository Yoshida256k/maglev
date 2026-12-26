// USB シリアル接続
//   - Web Serial : PC (Chrome / Edge)。OS の CDC ドライバ経由
//   - WebUSB     : Android Chrome。CDC-ACM を直接たたく (OS にドライバが無いので claim できる)
//   - Web Bluetooth : 通信用の S3（firmware/s3/src/bridge）を通して、地上の S3 とやり取りする
// どれも「1行受信ごとに onLine」「write(text)」の同じインターフェースにする。

const RP2040_VID = 0x2e8a;
const S3_VID = 0x303a, S3_PID = 0x1001;     // ESP32-S3 の内蔵 USB（USB-Serial/JTAG）。どの台も同じ
const BAUD = 115200;

class LineSplitter {
  constructor(onLine) {
    this.onLine = onLine;
    this.buf = "";
    this.dec = new TextDecoder();
  }
  push(bytes) {
    this.buf += this.dec.decode(bytes, { stream: true });
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, "");
      this.buf = this.buf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }
}

class Base {
  constructor() {
    this.onLine = () => {};
    this.onClose = () => {};
    this.closed = false;
    this._chain = Promise.resolve();
    this._enc = new TextEncoder();
  }
  // 書き込みは直列化 (同時 write で順序が崩れないように)
  write(text) {
    return this.writeBytes(this._enc.encode(text));
  }
  writeBytes(data) {
    this._chain = this._chain.then(() => this._write(data)).catch((e) => this._fail(e));
    return this._chain;
  }
  _fail(e) {
    if (this.closed) return;
    this.closed = true;
    this.onClose(e);
  }
}

// ---------------------------------------------------------------------
class SerialTransport extends Base {
  static supported() { return "serial" in navigator; }
  get kind() { return "Web Serial"; }

  async open() {
    this.port = await navigator.serial.requestPort({ filters: [{ usbVendorId: RP2040_VID }, { usbVendorId: S3_VID, usbProductId: S3_PID }] });
    this.s3 = this.port.getInfo?.().usbVendorId === S3_VID;
    await this.port.open({ baudRate: BAUD });
    if (this.s3) {
      // S3 は「DTR = OFF・RTS = ON」になった瞬間にリセットがかかる。ブラウザは両方 ON で開くので、RTS を先に、別々に下げる。
      // 両方 OFF にしておけば、閉じるときにもリセットされない
      await this.port.setSignals({ requestToSend: false });
      await this.port.setSignals({ dataTerminalReady: false });
    } else {
      // arduino-pico は DTR が立っていないと送信しないことがある
      await this.port.setSignals({ dataTerminalReady: true, requestToSend: true });
    }
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    const split = new LineSplitter((l) => this.onLine(l));
    (async () => {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) split.push(value);
        }
      } catch (e) {
        this._fail(e);
        return;
      }
      this._fail(new Error("closed"));
    })();
  }
  _write(data) { return this.writer.write(data); }

  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch {}
    try { this.reader?.releaseLock(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port?.close(); } catch {}
  }
}

// ---------------------------------------------------------------------
class UsbCdcTransport extends Base {
  static supported() { return "usb" in navigator; }
  get kind() { return "WebUSB"; }

  async open() {
    this.dev = await navigator.usb.requestDevice({ filters: [{ vendorId: RP2040_VID }, { vendorId: S3_VID, productId: S3_PID }] });
    const dev = this.dev;
    this.s3 = dev.vendorId === S3_VID;
    await dev.open();
    if (dev.configuration === null) await dev.selectConfiguration(1);

    let ctrl = null, data = null;
    for (const iface of dev.configuration.interfaces) {
      const alt = iface.alternates[0];
      if (alt.interfaceClass === 0x02 && !ctrl) ctrl = iface;          // CDC control
      if (alt.interfaceClass === 0x0a && !data) data = iface;          // CDC data
    }
    if (!data) throw new Error("CDC データインターフェースが見つかりません");
    const eps = data.alternates[0].endpoints;
    this.epIn = eps.find((e) => e.direction === "in" && e.type === "bulk");
    this.epOut = eps.find((e) => e.direction === "out" && e.type === "bulk");
    if (!this.epIn || !this.epOut) throw new Error("bulk エンドポイントが見つかりません");

    if (ctrl) await dev.claimInterface(ctrl.interfaceNumber);
    await dev.claimInterface(data.interfaceNumber);
    this.ctrlIf = ctrl ? ctrl.interfaceNumber : data.interfaceNumber;

    // SET_LINE_CODING (115200 8N1), SET_CONTROL_LINE_STATE (DTR | RTS。S3 は両方 OFF: リセットに使われる線なので)
    const lc = new Uint8Array(7);
    new DataView(lc.buffer).setUint32(0, BAUD, true);
    lc[6] = 8;
    await dev.controlTransferOut({ requestType: "class", recipient: "interface",
                                   request: 0x20, value: 0, index: this.ctrlIf }, lc);
    await dev.controlTransferOut({ requestType: "class", recipient: "interface",
                                   request: 0x22, value: this.s3 ? 0x00 : 0x03, index: this.ctrlIf });

    const split = new LineSplitter((l) => this.onLine(l));
    const size = this.epIn.packetSize || 64;
    (async () => {
      try {
        while (!this.closed) {
          const r = await dev.transferIn(this.epIn.endpointNumber, size);
          if (r.data && r.data.byteLength) split.push(new Uint8Array(r.data.buffer));
        }
      } catch (e) {
        this._fail(e);
      }
    })();
    this._onDisc = (ev) => { if (ev.device === dev) this._fail(new Error("切断されました")); };
    navigator.usb.addEventListener("disconnect", this._onDisc);
  }
  _write(data) { return this.dev.transferOut(this.epOut.endpointNumber, data); }

  async close() {
    this.closed = true;
    navigator.usb.removeEventListener("disconnect", this._onDisc);
    try {
      await this.dev.controlTransferOut({ requestType: "class", recipient: "interface",
                                          request: 0x22, value: 0x00, index: this.ctrlIf });
    } catch {}
    try { await this.dev.close(); } catch {}
  }
}

// ---------------------------------------------------------------------
// firmware/s3/src/bridge/ble.h と同じ値にする
const BLE_UUID = (n) => `d717221${n}-1986-42ea-a468-e94b1ef72be9`;
const DROPPABLE = /^INV (BEAT|STATUS)\n$/;   // 送信がつかえている間は、ためずに捨てる。古い合図が後から届くと、途切れが分からなくなる

class BleTransport extends Base {
  static supported() { return "bluetooth" in navigator; }
  get kind() { return "Bluetooth"; }

  // askKey(まちがえたか) → 暗証番号の文字列。やめたら ""
  constructor(askKey) {
    super();
    this.askKey = askKey;
    this.s3 = true;
    this.queue = [];
    this.busy = false;
  }

  async open() {
    this.dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [BLE_UUID(2)] }] });
    this._onDisc = () => { if (this.ready) this._fail(new Error("Bluetooth が切れました")); else this._gone?.(); };
    this.dev.addEventListener("gattserverdisconnected", this._onDisc);
    try {
      for (let wrong = false; ; wrong = true) {
        const key = await this.askKey(wrong);
        if (!key) throw new DOMException("cancelled", "NotFoundError");   // 選ぶ画面を閉じたときと同じ扱い
        const r = await this._login(key);
        if (r === "OK KEY") break;
        if (r === "ERR KEY locked") throw new Error("暗証番号を続けて間違えたため、30 秒待ってからつなぎ直してください");
        if (r !== "ERR KEY wrong") throw new Error("通信用のボードから返事がありません。近づけて、もう一度つないでください");
      }
    } catch (e) {
      await this.close();
      throw e;
    }
    this.ready = true;
  }

  // つないで暗証番号を送り、返事の行を返す（返事がなければ ""）
  async _login(key) {
    this.dev.gatt.disconnect();
    this._off?.();
    let reply = "";
    const split = new LineSplitter((l) => {
      if (this.ready) return this.onLine(l);
      if (/^(OK|ERR) KEY/.test(l)) { reply = l; this._gone?.(); } else (this.early ??= []).push(l);
    });
    const svc = await (await this.dev.gatt.connect()).getPrimaryService(BLE_UUID(2));
    this.rx = await svc.getCharacteristic(BLE_UUID(3));
    const tx = await svc.getCharacteristic(BLE_UUID(4));
    const got = (e) => split.push(new Uint8Array(e.target.value.buffer, e.target.value.byteOffset, e.target.value.byteLength));
    tx.addEventListener("characteristicvaluechanged", got);
    this._off = () => tx.removeEventListener("characteristicvaluechanged", got);   // やり直したときに、同じ行を 2 回受け取らない
    await tx.startNotifications();
    const wait = new Promise((r) => { this._gone = r; setTimeout(r, 4000); });
    await this.rx.writeValueWithoutResponse(this._enc.encode(`\nKEY ${key}\n`));
    await wait;
    this._gone = null;
    return reply;
  }

  // 1 行ずつ順に送る。非常停止は、待っているものを捨てて先に送る
  write(text) {
    if (this.early) { const l = this.early; this.early = null; l.forEach((x) => this.onLine(x)); }
    if (text === "INV ESTOP\n") this.queue = [];
    else if (DROPPABLE.test(text) && this.queue.includes(text)) return;
    this.queue.push(text);
    this._pump();
  }
  async _pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length && !this.closed) await this.rx.writeValueWithoutResponse(this._enc.encode(this.queue.shift()));
    } catch (e) { this._fail(e); }
    this.busy = false;
  }

  async close() {
    const ready = this.ready && !this.closed;
    this.queue = [];
    this.closed = true;
    this.dev?.removeEventListener("gattserverdisconnected", this._onDisc);
    // 電波は切った後も数秒つながっていることがあるので、終わりを伝えて、すぐ止めてもらう
    if (ready) try { await this.rx.writeValueWithoutResponse(this._enc.encode("BYE\n")); } catch {}
    try { this.dev?.gatt.disconnect(); } catch {}
  }
}

// ---------------------------------------------------------------------
export const isAndroid = /Android/i.test(navigator.userAgent);

// method: "auto" | "serial" | "usb"
export function availableMethods() {
  return { serial: SerialTransport.supported(), usb: UsbCdcTransport.supported(), ble: BleTransport.supported() };
}

export async function connect(method = "auto") {
  const av = availableMethods();
  let T;
  if (method === "serial") T = SerialTransport;
  else if (method === "usb") T = UsbCdcTransport;
  // Android では WebUSB を優先 (Web Serial の USB 対応は端末/版で差がある)
  else if (isAndroid) T = av.usb ? UsbCdcTransport : SerialTransport;
  else T = av.serial ? SerialTransport : UsbCdcTransport;
  if (!T.supported()) throw new Error("このブラウザは USB シリアルに対応していません (Chrome / Edge を使ってください)");
  const t = new T();
  await t.open();
  return t;
}

export async function connectBle(askKey) {
  const t = new BleTransport(askKey);
  await t.open();
  return t;
}
