import { connect } from "node:net";
import { Readable } from "node:stream";
import { WebSocketServer, createWebSocketStream } from "ws";

const mirrors = new Set([
  "genmirror.peacockos.org",
  "dl-cdn.alpinelinux.org",
  "download.opensuse.org",
  "images.linuxcontainers.org",
  "repo-default.voidlinux.org",
  "deb.debian.org",
  "security.debian.org",
  "ports.ubuntu.com",
  "mirror.archlinuxarm.org",
  "repo.voidlinux.org",
]);
export function target(address) {
  const [host, port, ...rest] = address.split(":");
  if (rest.length || !mirrors.has(host) || !["80", "443"].includes(port))
    return null;
  return { host, port: Number(port) };
}

export function installRelay(server, development = false) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
  let active = 0;
  server.on("upgrade", (req, socket, head) => {
    if (!req.url.startsWith("/relay?"))
      return development ? undefined : socket.destroy();
    const addr = target(
      new URL(req.url, "https://install.peacockos.org").searchParams.get(
        "target",
      ) || "",
    );
    const allowed = development
      ? /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(req.headers.origin)
      : req.headers.origin ===
        (process.env.ORIGIN || "https://install.peacockos.org");
    if (!allowed || !addr || active >= 128) return socket.destroy();
    active++;
    socket.once("close", () => active--);
    socket.on("error", () => socket.destroy());
    const remote = connect(addr);
    remote.setTimeout(90000, () => remote.destroy());
    socket.once("close", () => remote.destroy());
    remote.on("error", () => socket.destroy());
    remote.once("connect", () => {
      if (socket.destroyed) return remote.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => {
        const stream = createWebSocketStream(ws);
        stream.on("error", () => remote.destroy());
        remote.once("close", () => ws.close());
        stream.pipe(remote).pipe(stream);
      });
    });
  });
}
export async function mirror(req, res, next) {
  if (!req.url.startsWith("/mirror/")) return next();
  const path = req.url.slice(7);
  if (
    req.method !== "GET" ||
    !/^\/(edge|blueprints\/edge)\/[a-zA-Z0-9_+.\/-]+$/.test(path) ||
    path.includes("..")
  ) {
    res.writeHead(400).end();
    return;
  }
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const r = await fetch("https://genmirror.peacockos.org" + path, {
      redirect: "error",
      signal: abort.signal,
    });
    if (!r.ok) {
      res.writeHead(r.status).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    Readable.fromWeb(r.body)
      .on("error", () => res.destroy())
      .pipe(res);
  } catch {
    res.writeHead(502).end();
  }
}
