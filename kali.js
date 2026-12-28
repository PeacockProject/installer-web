// The default APT source uses HTTP and redirects to changing mirrors.
// Workers cannot open raw TCP sockets to Cloudflare-backed kali.download.
// Serve one origin-form request per tunnel from the fixed HTTPS archive.
// Never terminate CONNECT/TLS or forward client credentials to another host.
export function kaliHTTP({ host, port }) {
  return port === 80 && (host === "http.kali.org" || host === "kali.download");
}

export function serveKali(ws, fetchArchive = fetch) {
  const abort = new AbortController();
  const encoder = new TextEncoder();
  let idle,
    head = "",
    started = false,
    sentHeaders = false;
  function stop() {
    clearTimeout(idle);
    abort.abort();
    if (ws.readyState === 1) ws.close();
  }
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(stop, 90000);
  }
  function fail(status) {
    if (ws.readyState === 1)
      ws.send(
        encoder.encode(
          `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        ),
      );
  }
  async function download(lines) {
    const match =
      /^(GET|HEAD) (\/kali\/(?:dists|pool)\/[^\s#\\]+) HTTP\/1\.[01]$/.exec(
        lines.shift(),
      );
    if (!match) return fail("400 Bad Request");
    const [, method, path] = match;
    const url = new URL(path, "https://kali.download");
    if (!/^\/kali\/(dists|pool)\//.test(url.pathname))
      return fail("400 Bad Request");
    const headers = new Headers({ "Accept-Encoding": "identity" });
    for (const line of lines) {
      const h =
        /^(Range|If-Range|If-Modified-Since|If-None-Match):[ \t]*(.*)$/i.exec(
          line,
        );
      if (h) headers.set(h[1], h[2]);
    }
    const res = await fetchArchive(url, {
      method,
      headers,
      redirect: "manual",
      signal: abort.signal,
    });
    // Workers support manual and follow. Never follow archive redirects.
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      await res.body?.cancel();
      return fail("502 Bad Gateway");
    }
    let reply = `HTTP/1.1 ${res.status} ${res.statusText}\r\nConnection: close\r\n`;
    for (const name of [
      "Content-Length",
      "Content-Range",
      "Accept-Ranges",
      "Last-Modified",
      "ETag",
      "Content-Type",
    ]) {
      if (name === "Content-Length" && res.headers.has("content-encoding"))
        continue;
      const value = res.headers.get(name);
      if (value !== null) reply += `${name}: ${value}\r\n`;
    }
    sentHeaders = true;
    ws.send(encoder.encode(reply + "\r\n"));
    if (res.body)
      await res.body.pipeTo(
        new WritableStream({
          async write(chunk) {
            // Node exposes bufferedAmount. Pause the fetch when USB is slow.
            while (ws.bufferedAmount > 524288 && !abort.signal.aborted)
              await new Promise((resolve) => setTimeout(resolve, 10));
            if (abort.signal.aborted) return;
            touch();
            ws.send(chunk);
          },
        }),
        { signal: abort.signal },
      );
  }
  ws.addEventListener("close", stop);
  ws.addEventListener("error", stop);
  touch();
  ws.addEventListener("message", ({ data }) => {
    if (started) return;
    if (!(data instanceof ArrayBuffer) || head.length + data.byteLength > 65536)
      return stop();
    head += new TextDecoder().decode(data);
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    started = true;
    void download(head.slice(0, end).split("\r\n"))
      .catch(() => {
        // Never append an error body to a partially transferred package.
        if (!sentHeaders) fail("502 Bad Gateway");
      })
      .finally(stop);
  });
}
