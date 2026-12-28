import { USBTimeout, timed } from "./usbTimeout.js";
import {
  isMinkernelProduct,
  findCatalogDevice,
  productMatches,
} from "./catalogMatch.js";
const decode = new TextDecoder();
const encode = new TextEncoder();
class Refused extends Error {}
export class Fastboot {
  constructor(usb, onTimeout) {
    this.onTimeout = onTimeout;
    this.usb = usb;
  }
  async reply(expected = "OKAY") {
    const lines = [];
    for (let i = 0; i < 4096; i++) {
      const packet = decode.decode(await this.usb.read(64)).replace(/\0+$/, "");
      if (this.expired) throw Error("Fastboot connection expired");
      const type = packet.slice(0, 4),
        text = packet.slice(4).trim();
      if (type === "INFO" || type === "TEXT") {
        lines.push(text);
        continue;
      }
      if (type === "FAIL") throw new Refused(text || "Command rejected");
      if (type !== expected)
        throw Error("Unexpected fastboot response: " + type);
      return [...lines, text].join("\n").trim();
    }
    throw Error("Too many fastboot messages");
  }
  async command(cmd, expected) {
    if (this.expired) throw Error("Fastboot connection expired");
    // Bound read-only queries only. Never time out a flash or reboot here.
    if (
      cmd.startsWith("getvar:") ||
      cmd === "oem installedprp" ||
      cmd === "oem installedos"
    ) {
      try {
        await timed(
          this.usb.write(encode.encode(cmd)),
          "Sending fastboot " + cmd,
        );
        return await timed(this.reply(expected), "Waiting for fastboot " + cmd);
      } catch (e) {
        if (e instanceof USBTimeout) {
          this.expired = true;
          this.onTimeout?.();
        }
        throw e;
      }
    }
    await this.usb.write(encode.encode(cmd));
    return this.reply(expected);
  }
  async optional(cmd) {
    try {
      return await this.command(cmd);
    } catch (e) {
      if (e instanceof Refused) return "";
      throw e;
    }
  }
  async probe(devices) {
    const product = await this.command("getvar:product");
    const serial =
      this.usb.device.serialNumber || (await this.optional("getvar:serialno"));
    const minkernel = isMinkernelProduct(product);
    let codename = product;
    const fb = { serial, product, minkernel };
    let unlock = "unknown";
    if (minkernel) {
      codename =
        (await this.optional("getvar:minkernel-device")) ||
        serial.replace(/^MinKernel-/i, "");
      if (codename === "msm8953" && serial === "MinKernel-msm8953")
        codename = "daisy";
      if (
        /mimkermel23$/i.test(product) &&
        sessionStorage.getItem("oppo-serial") === serial
      )
        codename = "oppo-a16";
      fb.minkernelVersion = await this.optional("getvar:minkernel-version");
      fb.minkernelVersionChecked = !!fb.minkernelVersion;
      try {
        const prp = await this.command("oem installedprp");
        const version = /prp-version=(\S+)/i.exec(prp)?.[1];
        fb.prpChecked = fb.prpInstalled = !!version;
        fb.prpVersionUnreadable = version === "invalid";
        fb.prpVersion = fb.prpVersionUnreadable ? "" : version;
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        fb.prpChecked = /no prp/i.test(e.message);
        if (!fb.prpChecked) fb.prpProbeError = e.message;
      }
      try {
        fb.osChecked = fb.osInstalled = /os-installed=yes/i.test(
          await this.command("oem installedos"),
        );
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        fb.osChecked = /no bootable os|peacock_boot not found/i.test(e.message);
        if (!fb.osChecked) fb.osProbeError = e.message;
      }
    } else {
      if ((await this.optional("getvar:is-userspace")) === "yes")
        throw Error(
          "Restart into bootloader fastboot. Userspace fastbootd cannot install MinKernel.",
        );
      const value = await this.optional("getvar:unlocked");
      unlock = /^(yes|1|true)$/i.test(value)
        ? "unlocked"
        : /^(no|0|false)$/i.test(value)
          ? "locked"
          : "unknown";
    }
    const dev = findCatalogDevice({ codename }, devices);
    return {
      state: "fastboot",
      fastboot: fb,
      serial,
      unlock,
      codename,
      matchedPort: dev?.port,
    };
  }
  async flash(partition, bytes, progress) {
    if (!/^[a-z0-9_]+$/.test(partition) || !bytes.length)
      throw Error("Invalid flash recipe");
    const size = bytes.length.toString(16).padStart(8, "0");
    if ((await this.command("download:" + size, "DATA")).toLowerCase() !== size)
      throw Error("Wrong fastboot download size");
    for (let pos = 0; pos < bytes.length;) {
      const chunk = bytes.subarray(pos, pos + 262144);
      await this.usb.write(chunk);
      pos += chunk.length;
      progress(pos / bytes.length);
    }
    await this.reply();
    await this.command("flash:" + partition);
  }
}
export function partitions(dev, state, stage) {
  const fb = state.fastboot;
  if (
    !fb?.serial ||
    dev.port !== state.matchedPort ||
    dev.bootloader?.kind !== "minkernel" ||
    !["fastboot-bootimg", "fastboot"].includes(dev.flashMethod) ||
    dev.flash?.set_active
  )
    throw Error("Cannot confirm the phone and signed fastboot recipe.");
  if (
    stage === "minkernel" &&
    !fb.minkernel &&
    state.unlock === "unlocked" &&
    /^boot(_[ab])?$/.test(dev.flash.boot_partition)
  )
    return [dev.flash.boot_partition];
  if (
    stage === "prp" &&
    fb.minkernel &&
    productMatches(dev.flash.require_product, fb.product) &&
    dev.flash.partitions?.length &&
    dev.flash.partitions.every((p) => /^recovery(_[ab])?$/.test(p))
  )
    return dev.flash.partitions;
  if (
    stage === "minkernel-update" &&
    dev.port === "xiaomi-daisy" &&
    fb.serial === "MinKernel-msm8953" &&
    fb.minkernel &&
    state.codename === "daisy"
  )
    return ["minkernel"];
  throw Error(
    "Check the bootloader lock, device model and installation stage.",
  );
}
