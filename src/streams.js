import {openPackage} from "./packages.js";
// Peacock stream protocol v1. A short last packet delimits each transfer, even at full speed.
export function packet(id, op, data = new Uint8Array()) {
  if (data.length > 16376) throw Error("Oversized USB frame");
  const length = data.length + 7;
  const bytes = new Uint8Array(length + (length % 64 === 0 ? 1 : 0));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, id, true);
  bytes[4] = op;
  view.setUint16(5, data.length, true);
  bytes.set(data, 7);
  return bytes;
}

function channel(send, end) {
  let controller;
  const reader = new ReadableStream({
    start(c) {
      controller = c;
    },
  }).getReader();
  let closed = false;
  return {
    async read() {
      return (await reader.read()).value ?? null;
    },
    async write(bytes) {
      if (closed) throw Error("Stream closed");
      await send(bytes);
    },
    push(data) {
      if (!closed) controller.enqueue(data);
    },
    close() {
      if (closed) return;
      closed = true;
      controller.close();
      end();
    },
  };
}

export class Multiplexer {
  streams = new Map();
  next = 0;
  writes = Promise.resolve();
  constructor(usb) {
    this.usb = usb;
  }
  send(id, op, data) {
    this.writes = this.writes.then(() => this.usb.write(packet(id, op, data)));
    return this.writes;
  }
  async start() {
    await this.send(0, 4);
    this.receive().catch(() => this.stop());
  }
  async receive() {
    while (!this.closed) {
      const view = await this.usb.read(16384);
      const id = view.getUint32(0, true),
        op = view.getUint8(4),
        n = view.getUint16(5, true);
      if (n + 7 > view.byteLength) throw Error("Truncated USB frame");
      const s = this.streams.get(id);
      if (!s) continue;
      if (op === 1) s.ready(s);
      else if (op === 2)
        s.push(new Uint8Array(view.buffer, view.byteOffset + 7, n));
      else s.close();
    }
  }
  stop() {
    this.closed = true;
    for (const s of this.streams.values()) s.close();
  }
  async open() {
    if (this.closed) throw Error("Reconnect your phone");
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => s.close(), 10000);
      const s = channel(
        (data) => this.send(id, 2, data),
        () => {
          clearTimeout(timer);
          this.streams.delete(id);
          if (!this.closed) this.send(id, 3).catch(() => this.stop());
          reject(
            Error("Phone service unavailable. Wait for startup and reconnect."),
          );
        },
      );
      s.ready = () => {
        clearTimeout(timer);
        resolve(s);
      };
      this.streams.set(id, s);
      this.send(id, 1).catch(() => this.stop());
    });
  }
}

async function relay(addr) {
  const url = new URL("/relay", location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("target", addr);
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const stream = channel(
    async (bytes) => {
      while (socket.bufferedAmount > 524288 && socket.readyState === 1)
        await new Promise((r) => setTimeout(r, 10));
      if (socket.readyState !== 1) throw Error("Mirror relay closed");
      socket.send(bytes);
    },
    () => socket.close(),
  );
  socket.onmessage = (e) => stream.push(new Uint8Array(e.data));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => socket.close(), 15000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onclose = () => {
      clearTimeout(timer);
      stream.close();
      reject(Error("Mirror connection failed"));
    };
  });
  return stream;
}

let wasm;
async function load() {
  await import("./wasm_exec.js");
  const go = new Go();
  const { instance } = await WebAssembly.instantiateStreaming(
    fetch("/installer.wasm"),
    go.importObject,
  );
  go.run(instance);
}
export async function attach(usb, mode) {
  const mux = new Multiplexer(usb);
  let key;
  globalThis.peacockPin = (pin) => (key ??= pin) === pin;
  globalThis.usbMode = mode;
  globalThis.peacockPackage = openPackage;
  globalThis.peacockOpen = async (network, addr) => {
    if (network === "relay") return relay(addr);
    if (addr !== (mode === "prp" ? "172.16.42.1:22" : "172.16.42.1:4242"))
      throw Error("Wrong USB mode");
    return mux.open();
  };
  await Promise.all([
    mux.start(),
    (wasm ??= load().catch((e) => {
      wasm = null;
      throw e;
    })),
  ]);
  return mux;
}
export async function invoke(name, ...args) {
  if (!globalThis.peacockCall) throw Error("Reconnect your phone first.");
  const result = await new Promise((resolve, reject) =>
    peacockCall(name, JSON.stringify(args), resolve, reject),
  );
  return JSON.parse(result);
}
