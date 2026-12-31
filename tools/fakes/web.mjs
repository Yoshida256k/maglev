// check_drive.mjs が、ブラウザの中に入れる偽の通信（playwright の addInitScript に渡すので、外の変数は使えない）

// ---------------- ブラウザの中の偽の Web Serial。window.__pick で選んだボードにつながる ----------------
export function fakeSerial() {
  window.__pick = "ground"; window.__signals = []; window.__open = {};
  window.__push = (role, text) => window.__open[role]?.enqueue(new TextEncoder().encode(text));
  const port = (role) => ({
    getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
    async open() {
      this.readable = new ReadableStream({ start: (c) => { window.__open[role] = c; }, cancel: () => { delete window.__open[role]; } });
      this.writable = new WritableStream({ write: (u8) => window.__write(role, new TextDecoder().decode(u8)) });
    },
    async setSignals(s) { window.__signals.push(JSON.stringify(s)); },
    async close() { delete window.__open[role]; },
  });
  Object.defineProperty(navigator, "serial", { configurable: true, value: { requestPort: async () => port(window.__pick) } });
}

// 偽の Web Bluetooth。通信用の S3（src/bridge）のまね：暗証番号が合ったら、地上のボードと中継する
export function fakeBluetooth() {
  const bt = (window.__bt = { key: "246810", authed: false, open: false, stall: false, log: [] });
  let sink = null, dev = null, buf = "";
  class Tx extends EventTarget { async startNotifications() { sink = this; } }
  const emit = (t) => {
    const v = new TextEncoder().encode(t);
    for (let i = 0; i < v.length; i += 244) { sink.value = new DataView(v.slice(i, i + 244).buffer); sink.dispatchEvent(new Event("characteristicvaluechanged")); }
  };
  bt.push = (t) => { if (bt.open && bt.authed) emit(t); };
  bt.drop = () => { if (!bt.open) return; bt.open = false; const was = bt.authed; bt.authed = false; if (was) window.__write("ground", "INV DISABLE\n"); dev.dispatchEvent(new Event("gattserverdisconnected")); };
  const line = (l) => {
    if (!l) return;
    if (!bt.authed) {
      if (l === `KEY ${bt.key}`) { bt.authed = true; emit("OK KEY\nEVT BRIDGE GROUND 1\n"); } else { emit("ERR KEY wrong\n"); const n = bt.n; setTimeout(() => n === bt.n && bt.drop(), 50); }
    } else if (l === "BYE") { bt.log.push(l); bt.drop(); } else window.__write("ground", l + "\n");
  };
  const rx = { async writeValueWithoutResponse(u8) {
    if (!bt.open) throw new DOMException("GATT Server is disconnected", "NetworkError");
    while (bt.stall) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 5));
    if (!bt.open) return;                        // 送っている間に切れたら、届かない
    buf += new TextDecoder().decode(u8);
    for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); line(l); }
  } };
  const tx = new Tx();
  dev = new EventTarget();
  dev.gatt = { async connect() { bt.open = true; bt.n = (bt.n || 0) + 1; buf = ""; return { getPrimaryService: async () => ({ getCharacteristic: async (u) => (u.startsWith("d7172213") ? rx : tx) }) }; }, disconnect: () => bt.drop() };
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev } });
}
