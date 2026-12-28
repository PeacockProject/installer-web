// Exact destinations shared by the Worker and Node. Package managers open a
// new tunnel for each redirect or metalink destination. Review hosts here
// instead of letting remote mirror lists grant arbitrary TCP access.
const mirrors = new Set([
  "genmirror.peacockos.org",
  "images.linuxcontainers.org",
  "ports.ubuntu.com",

  // Alpine and Void
  "dl-cdn.alpinelinux.org",
  "repo-default.voidlinux.org",
  "repo.voidlinux.org",
  "repo-fastly.voidlinux.org",
  "repo-de.voidlinux.org",
  "repo-fi.voidlinux.org",

  // Debian and Kali
  "deb.debian.org",
  "cdn-fastly.deb.debian.org",
  "security.debian.org",
  "http.kali.org",
  "kali.download",
  "archive.kali.org",
  "archive-4.kali.org",

  // Arch Linux ARM geo redirector and regional mirrors
  "mirror.archlinuxarm.org",
  ...[
    "au",
    "br2",
    "ca.us",
    "de",
    "de3",
    "de4",
    "de5",
    "dk",
    "eu",
    "gr",
    "hu",
    "nj.us",
    "nl",
    "pt",
    "sg",
    "tw",
    "tw2",
    "za",
  ].map((region) => region + ".mirror.archlinuxarm.org"),

  // Fedora metalinks and repositories
  "mirrors.fedoraproject.org",
  "download.fedoraproject.org",
  "dl.fedoraproject.org",
  "archives.fedoraproject.org",

  // openSUSE repositories and MirrorCache
  "download.opensuse.org",
  "downloadcontent.opensuse.org",
  "cdn.opensuse.org",
  "mirrorcache.opensuse.org",
  "mirrorcache-eu.opensuse.org",
  "mirrorcache-us.opensuse.org",
  "slc-mirror.opensuse.org",
  "mirror-br.opensuse.org",

  // Selected public mirrors returned by the distribution directors
  "mirrors.kernel.org",
  "eu.edge.kernel.org",
  "mirror.alastyr.com",
  "mirror.aarnet.edu.au",
  "mirror.fcix.net",
  "mirror.math.princeton.edu",
  "mirror.rackspace.com",
  "mirrors.rit.edu",
  "ftp.gwdg.de",
  "ftp.halifax.rwth-aachen.de",
  "ftp-stud.hs-esslingen.de",
  "mirror1.hs-esslingen.de",
  "mirror.init7.net",
  "mirror.netcologne.de",
  "mirror.accum.se",
  "ftp.nluug.nl",
  "mirrors.dotsrc.org",
  "mirror.i3d.net",
  "mirror.liteserver.nl",
  "mirror.freedif.org",
  "ftp.jaist.ac.jp",
  "mirrors.ustc.edu.cn",
  "mirrors.tuna.tsinghua.edu.cn",
]);

export function target(address) {
  const [host, port, ...rest] = address.toLowerCase().split(":");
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
