// Both ends independently validate the repository and path. No caller can
// choose an upstream URL, supply credentials or follow an arbitrary redirect.
const archives = new Map([
  ["http.kali.org", ["kali.download", /^\/kali\/(dists|pool)\//]],
  ["kali.download", ["kali.download", /^\/kali\/(dists|pool)\//]],
  [
    "deb.debian.org",
    ["deb.debian.org", /^\/debian(-security)?\/(dists|pool)\//],
  ],
  [
    "security.debian.org",
    ["security.debian.org", /^\/debian-security\/(dists|pool)\//],
  ],
  [
    "mirror.archlinuxarm.org",
    ["de3.mirror.archlinuxarm.org", /^\/(aarch64|armv7h)\//],
  ],
  [
    "dl-cdn.alpinelinux.org",
    ["dl-cdn.alpinelinux.org", /^\/alpine\/(v\d+\.\d+|edge)\//],
  ],
  [
    "repo-default.voidlinux.org",
    ["repo-default.voidlinux.org", /^\/current\//],
  ],
  ["dl.fedoraproject.org", ["dl.fedoraproject.org", /^\/pub\/fedora\/linux\//]],
  [
    "download.opensuse.org",
    [
      "downloadcontent.opensuse.org",
      /^\/(ports|tumbleweed|repositories|distribution|update)\//,
    ],
  ],
]);

export function archiveURL(host, path) {
  const archive = archives.get(host);
  if (
    !archive ||
    !archive[1].test(path) ||
    !/^\/[a-zA-Z0-9_+.:~@/\-]+$/.test(path) ||
    path.split("/").some((p) => p === "." || p === "..")
  )
    return null;
  return "https://" + archive[0] + path;
}

export function packageHeaders(source) {
  const headers = new Headers();
  for (const key of [
    "Range",
    "If-Range",
    "If-None-Match",
    "If-Modified-Since",
  ]) {
    const value = source.get(key);
    if (value) headers.set(key, value);
  }
  return headers;
}

export function isHTML(response) {
  return /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(
    response.headers.get("Content-Type") || "",
  );
}

export const metadata = [
  "Content-Length",
  "Content-Range",
  "Accept-Ranges",
  "Last-Modified",
  "ETag",
];

// Pass the body through untouched. Copying chunks into WebSocket frames
// exhausted the Worker CPU budget on large package indexes.
export async function packageResponse(
  path,
  method,
  requestHeaders,
  signal,
  fetcher = fetch,
) {
  const route = /^\/packages\/([^/]+)(\/.*)$/.exec(path);
  const url = route && archiveURL(route[1], route[2]);
  if (!url || !["GET", "HEAD"].includes(method))
    return new Response(null, { status: 400 });
  const headers = packageHeaders(requestHeaders);
  headers.set("Accept-Encoding", "identity");
  // Fedora's primary host may serve an interactive HTML challenge to
  // server-side clients. Princeton mirrors the same /pub/fedora/linux tree.
  const mirror = new URL(url);
  if (mirror.hostname === "dl.fedoraproject.org")
    mirror.hostname = "mirror.math.princeton.edu";
  const upstream = await fetcher(mirror.href, {
    method,
    headers,
    signal,
    redirect: "manual",
    cache: "no-store",
  });
  if (
    (upstream.ok && isHTML(upstream)) ||
    (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304)
  ) {
    await upstream.body?.cancel();
    return new Response(null, { status: 502 });
  }
  const out = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": "attachment",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "no-store",
  });
  for (const key of metadata) {
    if (key === "Content-Length" && upstream.headers.has("Content-Encoding"))
      continue;
    const v = upstream.headers.get(key);
    if (v !== null) out.set(key, v);
  }
  return new Response(upstream.body, { headers: out, status: upstream.status });
}
