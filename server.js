import { createServer } from "node:http";
import sirv from "sirv";
import { installRelay, mirror } from "./network.js";

const serve = sirv("dist", { etag: true });
export const server = createServer((req, res) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss://install.peacockos.org https://kali.download https://deb.debian.org https://security.debian.org https://de3.mirror.archlinuxarm.org https://dl-cdn.alpinelinux.org https://repo-default.voidlinux.org https://dl.fedoraproject.org https://downloadcontent.opensuse.org; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  );
  res.setHeader("Permissions-Policy", "usb=(self)");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  mirror(req, res, () => serve(req, res));
});
installRelay(server);
if (import.meta.main)
  server.listen(
    Number(process.env.PORT || 8080),
    process.env.HOST || "127.0.0.1",
  );
