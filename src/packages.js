import { archiveURL, isHTML, metadata, packageHeaders } from "../packages.js";

// A failed CORS check should cost one probe per mirror, not one per package.
const unavailable = new Set();
export async function openPackage(method, raw, fields, fetcher = fetch) {
  const u = new URL(raw);
  if (
    u.protocol !== "http:" ||
    u.port ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !["GET", "HEAD"].includes(method)
  )
    return null;
  // APT sometimes escapes "+" and ":" in package versions.
  const path = u.pathname.replace(/%2b/gi, "+").replace(/%3a/gi, ":");
  const url = archiveURL(u.hostname, path);
  if (!url) return null;
  const headers = packageHeaders(new Headers(fields));
  let controller = new AbortController();
  const options = {
    method,
    headers,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  };
  const origin = new URL(url).origin;
  async function bounded(action, ms = 90000) {
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await action();
    } finally {
      clearTimeout(timer);
    }
  }
  let res;
  if (!unavailable.has(origin)) {
    try {
      res = await bounded(
        () =>
          fetcher(url, {
            ...options,
            mode: "cors",
            signal: controller.signal,
          }),
        10000,
      );
      if (
        res.type === "opaque" ||
        isHTML(res) ||
        (res.status === 206 && !res.headers.has("Content-Range"))
      ) {
        await res.body?.cancel();
        res = null;
      }
    } catch {
      res = null;
    }
    if (!res) {
      unavailable.add(origin);
      controller = new AbortController();
    }
  }
  if (!res)
    res = await bounded(
      () =>
        fetcher("/packages/" + u.hostname + path, {
          ...options,
          mode: "same-origin",
          signal: controller.signal,
        }),
      20000,
    );
  let head = `HTTP/1.1 ${res.status} ${res.statusText}\r\nConnection: close\r\n`;
  for (const key of metadata) {
    if (key === "Content-Length" && res.headers.has("Content-Encoding"))
      continue;
    const value = res.headers.get(key);
    if (value !== null) head += key + ": " + value + "\r\n";
  }
  let first = new TextEncoder().encode(head + "\r\n");
  const reader = res.body?.getReader();
  return {
    async read() {
      if (first) {
        const bytes = first;
        first = null;
        return bytes;
      }
      if (!reader) return null;
      return (await bounded(() => reader.read())).value ?? null;
    },
    close() {
      controller.abort();
      reader?.cancel().catch(() => {});
    },
  };
}
