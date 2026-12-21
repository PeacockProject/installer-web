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

export function validMirrorPath(path) {
  return (
    /^\/(edge|blueprints\/edge)\/[a-zA-Z0-9_+.\/-]+$/.test(path) &&
    !path.includes("..")
  );
}
