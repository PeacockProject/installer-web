import test from "node:test";
import assert from "node:assert/strict";
import { openPackage } from "./packages.js";
import { archiveURL, packageResponse } from "../packages.js";

const path = "/kali/dists/kali-rolling/main/binary-arm64/Packages.gz";
const source = "http://http.kali.org" + path;
const fallback = "/packages/http.kali.org" + path;
const destination = "https://kali.download" + path;
test("Direct browser download needs no WebSocket or fallback", async () => {
  const url = "http://deb.debian.org/debian/pool/main/p/package.deb";
  const stream = await openPackage(
    "GET",
    url,
    { Cookie: "private" },
    async (actual, options) => {
      assert.equal(actual, url.replace("http:", "https:"));
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.has("cookie"), false);
      return new Response(Uint8Array.of(0, 255));
    },
  );
  assert.match(
    new TextDecoder().decode(await stream.read()),
    /^HTTP\/1.1 200 /,
  );
  assert.deepEqual([...(await stream.read())], [0, 255]);
  assert.equal(await stream.read(), null);
  stream.close();
});
test("CORS denial selects same-origin streaming once and preserves resume metadata", async () => {
  const urls = [];
  const fetcher = async (url, options) => {
    urls.push(url);
    if (url === destination) throw TypeError("CORS");
    assert.equal(options.mode, "same-origin");
    return packageResponse(
      url,
      options.method,
      options.headers,
      options.signal,
      async (mirror, init) => {
        assert.equal(mirror, destination);
        assert.equal(init.headers.get("range"), "bytes=5-");
        assert.equal(init.redirect, "manual");
        assert.equal(init.headers.has("authorization"), false);
        return new Response("abc", {
          status: 206,
          headers: {
            "Content-Range": "bytes 5-7/8",
            "Content-Length": "3",
            "Set-Cookie": "bad=1",
          },
        });
      },
    );
  };
  for (let i = 0; i < 2; i++) {
    const stream = await openPackage(
      "GET",
      source,
      { Range: "bytes=5-", Authorization: "private" },
      fetcher,
    );
    const head = new TextDecoder().decode(await stream.read());
    assert.match(head, /206 .*Content-Range: bytes 5-7\/8/s);
    assert.doesNotMatch(head, /Set-Cookie/i);
    assert.equal(new TextDecoder().decode(await stream.read()), "abc");
    stream.close();
  }
  assert.deepEqual(urls, [destination, fallback, fallback]);
});
test("TLS, nonstandard ports and unknown paths stay outside the browser fetch path", async () => {
  for (const url of [
    source.replace("http:", "https:"),
    source.replace(".org/", ".org:8080/"),
    "http://127.0.0.1/",
    "http://http.kali.org/other",
  ]) {
    assert.equal(await openPackage("GET", url, {}, assert.fail), null);
  }
});
test("Package endpoint rejects arbitrary destinations and redirects", async () => {
  for (const [method, url] of [
    ["POST", fallback],
    ["GET", "/packages/example.com" + path],
    ["GET", fallback + "/../x"],
    ["GET", fallback + "%2f.."],
    ["GET", fallback + "?url=bad"],
  ]) {
    assert.equal(
      (
        await packageResponse(
          url,
          method,
          new Headers(),
          undefined,
          assert.fail,
        )
      ).status,
      400,
    );
  }
  assert.equal(archiveURL("http.kali.org", "/kali/pool/../other"), null);
  const res = await packageResponse(
    fallback,
    "GET",
    new Headers(),
    undefined,
    async () => Response.redirect("https://example.org/"),
  );
  assert.equal(res.status, 502);
});
test("HEAD and cached responses do not invent a body", async () => {
  for (const status of [200, 304]) {
    const r = await packageResponse(
      fallback,
      "HEAD",
      new Headers({ "If-None-Match": "abc" }),
      undefined,
      async (_, init) => {
        assert.equal(init.headers.get("If-None-Match"), "abc");
        assert.equal(init.method, "HEAD");
        return new Response(null, { status, headers: { ETag: "abc" } });
      },
    );
    assert.equal(r.status, status);
    assert.equal(r.body, null);
    assert.equal(r.headers.get("ETag"), "abc");
  }
});

test("Fedora uses the selected mirror and never returns an HTML challenge as a package", async () => {
  const suffix = "/pub/fedora/linux/releases/43/test.rpm";
  const res = await packageResponse(
    "/packages/dl.fedoraproject.org" + suffix,
    "GET",
    new Headers(),
    undefined,
    async (url) => {
      assert.equal(url, "https://mirror.math.princeton.edu" + suffix);
      return new Response("challenge", {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    },
  );
  assert.equal(res.status, 502);
  assert.equal(res.body, null);
});
