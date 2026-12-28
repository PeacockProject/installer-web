import { USBTimeout, timed } from "./usbTimeout.js";
import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import CredentialStore from "@yume-chan/adb-credential-web";
import {
  AdbDaemonWebUsbDevice,
  findUsbInterface,
} from "@yume-chan/adb-daemon-webusb";
import { Fastboot, partitions } from "./fastboot.js";
import { devices, images, image, versions } from "./mirror.js";
import { attach, invoke } from "./streams.js";
import { findCatalogDevice } from "./catalogMatch.js";

const events = new EventTarget();
export const emit = (globalThis.peacockEmit = (name, detail) =>
  events.dispatchEvent(new CustomEvent(name, { detail })));
export function onEvent(name, fn) {
  const listener = (e) => fn(e.detail);
  events.addEventListener(name, listener);
  return () => events.removeEventListener(name, listener);
}
const filters = [
  [66, 1],
  [66, 3],
  [80, 1],
  [80, 2],
].map(([subclassCode, protocolCode]) => ({
  classCode: 255,
  subclassCode,
  protocolCode,
}));
let device, fastboot, adb, mux, task, keepalive;
let polling,
  reading = false;
function pauseBoot(fb) {
  if (keepalive) return;
  keepalive = setInterval(() => {
    if (!polling && !reading && !task?.writing) {
      polling = fb
        .command("getvar:product")
        .catch(() => clearInterval(keepalive))
        .finally(() => (polling = null));
    }
  }, 300);
}
async function exclusive(work) {
  if (reading) throw Error("A USB check is already in progress");
  reading = true;
  try {
    await polling;
    return await work();
  } finally {
    reading = false;
  }
}
let history = "";
onEvent("prp:log", (line) => {
  history = (history + line).slice(-200000);
});
export const GetLog = async () => history;
let state = { state: "none" };
export const current = () => state;
function publish(next) {
  state = next;
  emit("device:state", state);
  return state;
}
function reset(next = { state: "none" }) {
  clearInterval(keepalive);
  keepalive = null;
  mux?.stop();
  history = "";
  if (mux)
    invoke(state.state === "prp" ? "PRPDisconnect" : "OOBEDisconnect").catch(
      () => {},
    );
  mux = adb = fastboot = device = null;
  publish(next);
}
export async function finishSetup(revision, values) {
  const phone = device;
  await invoke("OOBEAnswer", revision, "finish", values);
  if (device && phone !== device) return;
  reset({ state: "complete" });
  await phone?.close().catch(() => {});
}
navigator.usb?.addEventListener("disconnect", (e) => {
  if (device === e.device) reset();
});
window.addEventListener("beforeunload", (e) => {
  if (task || mux) {
    e.preventDefault();
    e.returnValue = "";
  }
});

async function openUSB(d, { configuration, interface_, alternate }) {
  const number = interface_.interfaceNumber;
  const reconnect = "Unplug the phone, reconnect and select it again.";
  await timed(d.open(), "Opening the USB device", reconnect);
  if (d.configuration?.configurationValue !== configuration.configurationValue)
    await timed(
      d.selectConfiguration(configuration.configurationValue),
      "Selecting the USB configuration",
      reconnect,
    );
  const hint =
    alternate.interfaceSubclass === 80
      ? "On Windows, check WinUSB for the Peacock vendor interface only. Leave RNDIS unchanged."
      : "Check the fastboot driver and USB permissions.";
  await timed(
    d.claimInterface(number),
    "Claiming USB interface " + number,
    hint + " " + reconnect,
  );
  if (alternate.alternateSetting !== interface_.alternate.alternateSetting)
    await timed(
      d.selectAlternateInterface(number, alternate.alternateSetting),
      "Selecting the USB alternate setting",
      reconnect,
    );
  const endpoint = (dir) =>
    alternate.endpoints.find((e) => e.type === "bulk" && e.direction === dir)
      .endpointNumber;
  const input = endpoint("in"),
    output = endpoint("out");
  return {
    device: d,
    async write(data) {
      const r = await d.transferOut(output, data);
      if (r.status !== "ok" || r.bytesWritten !== data.length)
        throw Error("Incomplete USB write");
    },
    async read(size) {
      const r = await d.transferIn(input, size);
      if (r.status !== "ok" || !r.data?.byteLength)
        throw Error("Incomplete USB response");
      return r.data;
    },
  };
}
async function android(d, intf) {
  const target = new AdbDaemonWebUsbDevice(d, intf, navigator.usb);
  const connection = await target.connect();
  publish({ state: "adb_unauthorized", model: d.productName });
  const transport = await AdbDaemonTransport.authenticate({
    serial: target.serial,
    connection,
    credentialStore: new CredentialStore("PeacockOS Installer"),
  });
  adb = new Adb(transport);
  const [model, manufacturer, codename, lock] = await Promise.all(
    [
      "ro.product.model",
      "ro.product.manufacturer",
      "ro.product.device",
      "ro.boot.flash.locked",
    ].map((p) => adb.getProp(p)),
  );
  return publish({
    state: "adb",
    serial: target.serial,
    model,
    manufacturer,
    codename,
    unlock: lock === "1" ? "locked" : lock === "0" ? "unlocked" : "unknown",
  });
}
function loadCatalog() {
  return timed(
    devices(),
    "Loading the device catalog",
    "Check your Internet connection and retry.",
    15000,
  );
}
export async function check() {
  if (task) throw Error("Another operation is running.");
  if (fastboot)
    return exclusive(async () =>
      publish(await fastboot.probe(await loadCatalog())),
    );
  if (adb) return state;
  const d = await navigator.usb.requestDevice({ filters });
  device = d;
  try {
    const intf = filters.map((f) => findUsbInterface(d, f)).find(Boolean);
    if (!intf)
      throw Error("Choose an ADB, fastboot, recovery or setup interface.");
    const { interfaceSubclass: sub, interfaceProtocol: proto } = intf.alternate;
    if (sub === 66 && proto === 1) return await android(d, intf);
    const usb = await openUSB(d, intf);
    if (sub === 80) {
      const mode = proto === 1 ? "prp" : "oobe";
      const connected = await attach(usb, mode);
      if (device !== d) {
        connected.stop();
        throw Error("Phone disconnected. Select it again.");
      }
      mux = connected;
      return publish({ state: mode, serial: d.serialNumber });
    }
    const fb = new Fastboot(usb, () => {
      if (fastboot === fb) {
        reset();
        d.close().catch(() => {});
      }
    });
    const list = await loadCatalog();
    if (device !== d) throw Error("Phone disconnected. Select it again.");
    const next = await fb.probe(list);
    if (device !== d) throw Error("Phone disconnected. Select it again.");
    fastboot = fb;
    if (next.fastboot.minkernel) {
      pauseBoot(fastboot);
      const expected = sessionStorage.getItem("update:" + next.serial);
      if (expected && next.fastboot.minkernelVersion === expected)
        sessionStorage.removeItem("update:" + next.serial);
      else if (expected)
        next.error = "Update unverified. Expected MinKernel " + expected + ".";
    }
    return publish(next);
  } catch (e) {
    if (device === d) reset();
    // A pending claim cannot be cancelled and may also block close().
    const closing = d.close().catch(() => {});
    if (!(e instanceof USBTimeout))
      await timed(closing, "Closing USB", "", 1000).catch(() => {});
    if (e.name === "NetworkError")
      throw Error(
        "Close other USB tools, check USB permissions and reconnect. " +
          e.message,
      );
    throw e;
  }
}
function matching(port, list) {
  const dev = findCatalogDevice(state, list);
  if (!port || dev?.port !== port)
    throw Error("Phone changed. Check the connection again.");
  return dev;
}
export async function recovery(port) {
  const fb = state.fastboot;
  const dev = matching(port, await devices());
  const get = await images(dev);
  const latestVersion = get("prp")?.version,
    latestMinkernel = get("mk")?.version;
  const newer = (latest, installed) =>
    !!latest &&
    !!installed &&
    versions(latest.replace(/-\d+$/, ""), installed) > 0;
  const status = !fb.prpChecked
    ? "unknown"
    : !fb.prpInstalled
      ? "not_installed"
      : !fb.prpVersion
        ? "unreadable"
        : !latestVersion
          ? "unavailable"
          : newer(latestVersion, fb.prpVersion)
            ? "outdated"
            : "current";
  return {
    port,
    serial: fb.serial,
    status,
    latestVersion,
    latestMinkernel,
    updateAvailable:
      port === "xiaomi-daisy" &&
      fb.serial === "MinKernel-msm8953" &&
      newer(latestMinkernel, fb.minkernelVersion),
  };
}
export async function boot(port, recovery) {
  if (reading || task || !fastboot) throw Error("Fastboot unavailable");
  const fb = fastboot;
  const before = state;
  const fresh = await exclusive(async () => fb.probe(await devices()));
  if (
    !fresh.fastboot.minkernel ||
    fresh.matchedPort !== port ||
    fresh.serial !== before.serial
  )
    throw Error("Cannot confirm MinKernel");
  if (!recovery && fresh.fastboot.osChecked && !fresh.fastboot.osInstalled)
    throw Error("No bootable OS found");
  await exclusive(() =>
    fb.command(
      recovery
        ? "reboot-recovery"
        : /mimkermel/i.test(fresh.fastboot.product)
          ? "continue"
          : "oem boot",
    ),
  );
}
export async function rebootAndroid() {
  if (!adb) throw Error("Reconnect Android first");
  await adb.power.bootloader();
}
export function cancel(id) {
  if (task?.id !== id || task.writing) return false;
  task.controller.abort();
  return true;
}
export function start(port, stage, installed, latest) {
  if (reading || task || !fastboot)
    throw Error("Connect in fastboot mode first.");
  const op = (task = {
    id: crypto.randomUUID(),
    controller: new AbortController(),
  });
  const fb = fastboot,
    before = state;
  const phase = (phase, percent, message) =>
    emit("flash:phase", {
      taskId: op.id,
      port,
      stage,
      phase,
      percent,
      message,
    });
  const log = (line) => emit("flash:log", line + "\n");
  async function run() {
    const list = await devices();
    const dev = matching(port, list);
    const targets = partitions(dev, before, stage);
    const entry = (await images(dev))(stage === "prp" ? "prp" : "mk");
    if (!entry) throw Error("No matching signed image available.");
    log("Downloading " + entry.file);
    const bytes = await image(entry, op.controller.signal, (p) =>
      phase("download", Math.floor(p * 45), "Downloading " + entry.version),
    );
    phase("verify", 48, "Checking the phone");
    log("Verified SHA-256 " + entry.sha256);
    op.writing = true;
    const fresh = await exclusive(() => fb.probe(list));
    partitions(dev, fresh, stage);
    if (
      fresh.serial !== before.serial ||
      fresh.fastboot.product !== before.fastboot.product ||
      fb !== fastboot
    )
      throw Error("USB device changed");
    if (
      stage === "minkernel-update" &&
      (latest !== entry.version ||
        installed !== fresh.fastboot.minkernelVersion ||
        bytes.length > 8388608 ||
        (await fb.command("getvar:partition-size:minkernel")) !== "0x00800000")
    )
      throw Error("Cannot verify the update region or version.");
    op.controller.signal.throwIfAborted();
    for (const target of targets) {
      log("Writing " + target);
      await fb.flash(target, bytes, (p) =>
        phase("write", 50 + Math.floor(40 * p), "Writing " + target),
      );
    }
    if (dev.port === "oppo-a16" && stage === "minkernel")
      sessionStorage.setItem("oppo-serial", fresh.serial);
    if (stage === "minkernel-update")
      sessionStorage.setItem(
        "update:" + fresh.serial,
        latest.replace(/-\d+$/, ""),
      );
    phase("reboot", 95, "Restarting phone");
    clearInterval(keepalive);
    keepalive = null;
    await fb.command(stage === "prp" ? "reboot-recovery" : "reboot");
    emit("flash:done", {
      taskId: op.id,
      port,
      stage,
      version: entry.version,
      sha256: entry.sha256,
    });
  }
  run()
    .catch((e) =>
      emit(
        "flash:error",
        e.name === "AbortError" ? "Download cancelled" : e.message,
      ),
    )
    .finally(() => (task = null));
  return op.id;
}
