import { parse } from "smol-toml";
import anchor from "../wasm/genmirror.pub?raw";

const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const utf8 = new TextEncoder();
export async function verify(bytes, signature) {
  const [, line, comment, global] = signature.trim().split(/\r?\n/);
  const key = decode(anchor.split("\n")[1]);
  const raw = decode(line);
  if (
    raw.length !== 74 ||
    !key.slice(0, 10).every((v, i) => v === raw[i]) ||
    !comment.startsWith("trusted comment: ")
  )
    throw Error("Unknown signing key");
  const pub = await crypto.subtle.importKey(
    "raw",
    key.slice(10),
    "Ed25519",
    false,
    ["verify"],
  );
  const sig = raw.slice(10);
  const signed = Uint8Array.from([...sig, ...utf8.encode(comment.slice(17))]);
  if (
    !(await crypto.subtle.verify("Ed25519", pub, sig, bytes)) ||
    !(await crypto.subtle.verify("Ed25519", pub, decode(global), signed))
  )
    throw Error("Mirror signature verification failed");
}
async function download(path, max = 8388608, signal, progress) {
  const r = await fetch("/mirror/" + path, { signal, cache: "no-store" });
  if (!r.ok) throw Error("Mirror returned " + r.status + " for " + path);
  const reader = r.body.getReader();
  const bytes = new Uint8Array(max);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > max) {
      await reader.cancel();
      throw Error("Unexpected download size");
    }
    bytes.set(value, offset);
    offset += value.length;
    progress?.(offset / max);
  }
  return bytes.subarray(0, offset);
}
async function signed(path) {
  const [bytes, sig] = await Promise.all([
    download(path),
    download(path + ".sig", 16384),
  ]);
  const decoder = new TextDecoder();
  await verify(bytes, decoder.decode(sig));
  const index = parse(decoder.decode(bytes));
  if (index.schema !== 1) throw Error("Unsupported mirror schema");
  return index;
}
let catalog;
export function devices(refresh = false) {
  if (refresh) catalog = null;
  return (catalog ??= signed("edge/devices.toml")
    .then(({ device }) =>
      device.map((d) => ({ ...d, flashMethod: d.flash_method })),
    )
    .catch((e) => {
      catalog = null;
      throw e;
    }));
}
export const flavors = async () =>
  (await signed("blueprints/edge/index.toml")).flavor;
export const versions = (a, b) => a.localeCompare(b, "en", { numeric: true });
export async function images(dev) {
  const index = await signed("edge/images/index.toml");
  const entries = index.image
    .filter((i) => i.device === dev.port && i.arch === dev.arch)
    .sort((a, b) => versions(b.version, a.version));
  return (kind) => entries.find((i) => i.kind === kind);
}
export async function image(entry, signal, progress) {
  if (
    !entry ||
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    entry.size > 268435456 ||
    entry.file.includes("..")
  )
    throw Error("Missing or invalid signed image");
  const data = await download(
    "edge/images/" + entry.file,
    entry.size,
    signal,
    progress,
  );
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if (
    data.length !== entry.size ||
    Array.from(hash, (x) => x.toString(16).padStart(2, "0")).join("") !==
      entry.sha256
  )
    throw Error("Image verification failed");
  return data;
}
