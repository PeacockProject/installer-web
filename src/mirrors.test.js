import { once } from "node:events";
import { duplexPair } from "node:stream";
import WebSocket from "ws";
import { createServer } from "node:http";
import { installRelay } from "../network.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { target } from "../mirrors.js";
import { kaliHTTP, serveKali } from "../kali.js";

const sources = {
  alpine: ["dl-cdn.alpinelinux.org"],
  arch: [
    "mirror.archlinuxarm.org",
    "de3.mirror.archlinuxarm.org",
    "ca.us.mirror.archlinuxarm.org",
  ],
  debian: [
    "deb.debian.org",
    "security.debian.org",
    "cdn-fastly.deb.debian.org",
  ],
  fedora: [
    "mirrors.fedoraproject.org",
    "dl.fedoraproject.org",
    "mirrors.kernel.org",
  ],
  kali: ["http.kali.org", "kali.download", "archive-4.kali.org"],
  opensuse: ["download.opensuse.org", "cdn.opensuse.org", "ftp.gwdg.de"],
  void: ["repo-default.voidlinux.org", "repo-fastly.voidlinux.org"],
};
for (const [distro, hosts] of Object.entries(sources)) {
  test(distro + " repository and mirror destinations", () => {
    for (const host of hosts)
      for (const port of [80, 443])
        assert.deepEqual(target(host + ":" + port), { host, port });
  });
}
test("No wildcard hosts, alternate ports or URL syntax", () => {
  for (const addr of [
    "bad.mirror.archlinuxarm.org:80",
    "http.kali.org.example:443",
    "kali.download:8080",
    "localhost@kali.download:80",
    "kali.download:80/path",
    "https://dl.fedoraproject.org:443",
  ])
    assert.equal(target(addr), null);
  assert.equal(kaliHTTP(target("HTTP.KALI.ORG:80")), true);
  assert.equal(kaliHTTP(target("http.kali.org:443")), false);
  assert.equal(kaliHTTP(target("deb.debian.org:80")), false);
});

async function request(chunks, fetchArchive) {
  const ws = new EventTarget();
  ws.readyState = 1;
  const output = [];
  ws.send = (bytes) => output.push(Buffer.from(bytes));
  const closed = new Promise((resolve) => {
    ws.close = () => {
      ws.readyState = 3;
      resolve();
    };
  });
  serveKali(ws, fetchArchive);
  for (const s of chunks)
    ws.dispatchEvent(
      new MessageEvent("message", { data: new TextEncoder().encode(s).buffer }),
    );
  await closed;
  return Buffer.concat(output);
}

test("Kali APT resumes a binary package over a fixed HTTPS origin", async () => {
  let seen;
  const out = await request(
    [
      "GET /kali/pool/main/a/a/a+1.deb HTTP/1.1\r\nHost: example.org\r\nRan",
      "ge: bytes=1-\r\nAuthorization: secret\r\n\r\n",
    ],
    async (url, opts) => {
      seen = { url: url.href, opts };
      return new Response(new Uint8Array([0, 255]), {
        status: 206,
        headers: { "Content-Range": "bytes 1-2/3", "Content-Length": "2" },
      });
    },
  );
  assert.equal(seen.url, "https://kali.download/kali/pool/main/a/a/a+1.deb");
  assert.equal(seen.opts.redirect, "manual");
  assert.equal(seen.opts.headers.get("Range"), "bytes=1-");
  assert.equal(seen.opts.headers.has("Authorization"), false);
  assert.match(out.toString(), /^HTTP\/1.1 206 .*Content-Range: bytes 1-2\/3/s);
  assert.deepEqual([...out.subarray(-2)], [0, 255]);
});
test("Kali metadata checks preserve validators and report fetch errors", async () => {
  const head = [
    "HEAD /kali/dists/kali-rolling/InRelease HTTP/1.1\r\nIf-None-Match: abc\r\n\r\n",
  ];
  const out = await request(head, async (_, opts) => {
    assert.equal(opts.method, "HEAD");
    assert.equal(opts.headers.get("If-None-Match"), "abc");
    return new Response(null, { status: 304 });
  });
  assert.match(out.toString(), /^HTTP\/1.1 304 /);
  assert.match(
    (
      await request(head, async () => {
        throw Error();
      })
    ).toString(),
    /^HTTP\/1.1 502 /,
  );
});
test("Reject requests outside Kali archive trees before fetching", async () => {
  let calls = 0;
  for (const line of [
    "POST /kali/dists/x",
    "GET //evil.invalid/kali/pool/a",
    "GET /kali/pool/../../admin",
    "GET /kali/dists/%2e%2e/admin",
    "GET /other",
  ]) {
    const out = await request([line + " HTTP/1.1\r\n\r\n"], async () => {
      calls++;
    });
    assert.match(out.toString(), /^HTTP\/1.1 400 /);
  }
  assert.equal(calls, 0);
});

test(
  "Node relay upgrades an in-memory WebSocket and serves Kali metadata",
  { timeout: 3000 },
  async (t) => {
    const server = createServer();
    installRelay(server, true);
    t.mock.method(
      globalThis,
      "fetch",
      async (url) => new Response("metadata for " + url.href),
    );
    const [socket, peer] = duplexPair();
    server.emit("connection", socket);
    const ws = new WebSocket("ws://localhost/relay?target=http.kali.org%3A80", {
      origin: "http://localhost:5173",
      createConnection: () => peer,
    });
    let body = "";
    ws.on("message", (data) => (body += data.toString()));
    await once(ws, "open");
    ws.send(
      Buffer.from(
        "GET /kali/dists/kali-rolling/InRelease HTTP/1.1\r\nHost: http.kali.org\r\n\r\n",
      ),
    );
    await once(ws, "close");
    assert.match(
      body,
      /metadata for https:\/\/kali.download\/kali\/dists\/kali-rolling\/InRelease/,
    );
  },
);

test("Kali relay refuses archive redirects", async () => {
  const out = await request(
    ["GET /kali/dists/kali-rolling/InRelease HTTP/1.1\r\n\r\n"],
    async () => Response.redirect("https://example.org/"),
  );
  assert.match(out.toString(), /^HTTP\/1.1 502 /);
  assert.ok(!out.includes("example.org"));
});
