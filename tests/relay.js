// Exercise a real HTTPS mirror request through the deployed binary WebSocket.
import { once } from "node:events";
import { connect } from "node:tls";
import assert from "node:assert/strict";
import { WebSocket, createWebSocketStream } from "ws";

const origin = process.env.INSTALLER_URL ?? "https://install.peacockos.org";
const host = "genmirror.peacockos.org";
const url = new URL("/relay", origin);
url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
url.searchParams.set("target", host + ":443");
const ws = new WebSocket(url, { origin, handshakeTimeout: 15000 });
try {
  await once(ws, "open");
  const socket = connect({
    socket: createWebSocketStream(ws),
    servername: host,
  });
  socket.setTimeout(20000, () => socket.destroy(Error("Relay timed out")));
  await once(socket, "secureConnect");
  socket.write(
    "GET /edge/devices.toml HTTP/1.1\r\nHost: " +
      host +
      "\r\nConnection: close\r\n\r\n",
  );
  let response = "";
  for await (const data of socket) response += data.toString();
  assert.match(response, /^HTTP\/1\.1 200 /);
  assert.match(response, /\[\[device\]\]/);
  console.log("Catalog received over TLS through the mirror relay");
} finally {
  ws.terminate();
}
