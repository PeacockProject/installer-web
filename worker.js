import { packageResponse } from "./packages.js";
import { kaliHTTP, serveKali } from "./kali.js";
import { connect } from "cloudflare:sockets";
import { target, validMirrorPath } from "./mirrors.js";

async function mirror(path, request) {
  if (request.method !== "GET" || !validMirrorPath(path))
    return new Response(null, { status: 400 });
  const upstream = await fetch("https://genmirror.peacockos.org" + path, {
    redirect: "manual",
    cache: "no-store",
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return new Response(null, {
      status: upstream.status >= 400 ? upstream.status : 502,
    });
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

async function relay(request, url, env) {
  const addr = target(url.searchParams.get("target") || "");
  if (
    request.method !== "GET" ||
    request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
  )
    return new Response(null, { status: 426 });
  if (!addr || request.headers.get("Origin") !== url.origin)
    return new Response(null, { status: 403 });
  const { success } = await env.RELAY_LIMIT.limit({
    key: request.headers.get("CF-Connecting-IP") || "local",
  });
  if (!success) return new Response(null, { status: 429 });
  if (kaliHTTP(addr)) {
    const [client, ws] = Object.values(new WebSocketPair());
    ws.binaryType = "arraybuffer";
    ws.accept();
    serveKali(ws);
    return new Response(null, { status: 101, webSocket: client });
  }
  const tcp = connect({ hostname: addr.host, port: addr.port });
  tcp.closed.catch(() => {});
  await tcp.opened;
  const [client, ws] = Object.values(new WebSocketPair());
  ws.binaryType = "arraybuffer";
  ws.accept();
  const writer = tcp.writable.getWriter();
  let done = false,
    idle;
  function close(code = 1000) {
    if (done) return;
    done = true;
    clearTimeout(idle);
    tcp.close().catch(() => {});
    if (ws.readyState === 1) ws.close(code, "");
  }
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(() => close(), 90000);
  }
  touch();
  ws.addEventListener("close", () => close());
  ws.addEventListener("error", () => close(1011));
  ws.addEventListener("message", ({ data }) => {
    if (done) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength > 65536)
      return close(1003);
    touch();
    writer.write(new Uint8Array(data)).catch(() => close(1011));
  });
  tcp.readable
    .pipeTo(
      new WritableStream({
        write(chunk) {
          touch();
          ws.send(chunk);
        },
      }),
    )
    .then(
      () => close(),
      () => close(1011),
    );
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/packages/")) {
        const site = request.headers.get("Sec-Fetch-Site");
        if ((site && site !== "same-origin") || url.search)
          return new Response(null, { status: 403 });
        const { success } = await env.RELAY_LIMIT.limit({
          key: request.headers.get("CF-Connecting-IP") || "local",
        });
        if (!success) return new Response(null, { status: 429 });
        return await packageResponse(
          url.pathname,
          request.method,
          request.headers,
          request.signal,
        );
      }
      if (url.pathname === "/relay") return await relay(request, url, env);
      if (url.pathname.startsWith("/mirror/"))
        return await mirror(url.pathname.slice(7), request);
      return new Response("Not found", { status: 404 });
    } catch {
      return new Response("Mirror unavailable", { status: 502 });
    }
  },
};
