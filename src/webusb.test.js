import { test } from "node:test";
import assert from "node:assert/strict";
import { Fastboot, partitions } from "./fastboot.js";
import { packet } from "./streams.js";
import { target, validMirrorPath } from "../mirrors.js";

const dev = {
  port: "xiaomi-daisy",
  flashMethod: "fastboot-bootimg",
  bootloader: { kind: "minkernel" },
  codenames: ["daisy"],
  flash: {
    boot_partition: "boot_a",
    partitions: ["recovery"],
    require_product: "MinKernel",
  },
};
function fixture(...responses) {
  const writes = [];
  const usb = {
    device: { serialNumber: "MinKernel-msm8953" },
    async read() {
      assert.ok(responses.length);
      return new DataView(new TextEncoder().encode(responses.shift()).buffer);
    },
    async write(b) {
      writes.push(b);
    },
  };
  return { fb: new Fastboot(usb), writes };
}
test("Stock fastboot only writes boot after a positive unlock check", async () => {
  const state = {
    matchedPort: dev.port,
    fastboot: { serial: "123", minkernel: false },
    unlock: "unlocked",
  };
  assert.deepEqual(partitions(dev, state, "minkernel"), ["boot_a"]);
  for (const unlock of ["unknown", "locked"])
    assert.throws(() => partitions(dev, { ...state, unlock }, "minkernel"));
  assert.throws(() =>
    partitions(dev, { ...state, matchedPort: "other" }, "minkernel"),
  );
  assert.throws(() => partitions(dev, state, "prp"));
  assert.throws(() => partitions(dev, state, "minkernel-update"));
  await assert.rejects(
    fixture("OKAYdaisy", "OKAYyes").fb.probe([dev]),
    /fastbootd/,
  );
});
test("MinKernel reads both markers and only targets recovery for PRP", async () => {
  const { fb } = fixture(
    "OKAYMinKernel",
    "OKAYdaisy",
    "OKAY0.0.22",
    "INFOprp-version=0.0.48",
    "OKAY",
    "INFOos-installed=yes",
    "OKAY",
  );
  const state = await fb.probe([dev]);
  assert.equal(state.fastboot.prpVersion, "0.0.48");
  assert.equal(state.fastboot.osInstalled, true);
  assert.deepEqual(partitions(dev, state, "prp"), ["recovery"]);
  assert.throws(() => partitions(dev, state, "minkernel"));
  assert.throws(() =>
    partitions({ ...dev, flash: { partitions: ["userdata"] } }, state, "prp"),
  );
});
test("Flash requires DATA length, successful transfer and final confirmation", async () => {
  const { fb, writes } = fixture("DATA00000004", "OKAY", "INFOwriting", "OKAY");
  const bytes = Uint8Array.of(1, 2, 3, 4);
  await fb.flash("recovery", bytes, () => {});
  assert.equal(new TextDecoder().decode(writes[0]), "download:00000004");
  assert.deepEqual(writes[1], bytes);
  assert.equal(new TextDecoder().decode(writes[2]), "flash:recovery");
  for (const replies of [
    ["DATA00000003"],
    ["DATA00000004", "FAILshort write"],
  ]) {
    const bad = fixture(...replies);
    await assert.rejects(bad.fb.flash("recovery", bytes, () => {}));
    assert.ok(bad.writes.length < 3);
  }
});
test("USB frames terminate with short packets and preserve payload length", () => {
  for (const length of [0, 1, 57, 505, 1017, 16376]) {
    const data = packet(23, 2, new Uint8Array(length));
    assert.notEqual(data.length % 64, 0);
    assert.equal(new DataView(data.buffer).getUint16(5, true), length);
    assert.ok(data.length <= 16384);
  }
  assert.throws(() => packet(1, 2, new Uint8Array(16377)));
});
test("Relay only accepts named distribution mirrors on web ports", () => {
  for (const addr of [
    "localhost:80",
    "127.0.0.1:443",
    "genmirror.peacockos.org:22",
    "example.com:80",
    "genmirror.peacockos.org:80:443",
    "[::1]:443",
  ])
    assert.equal(target(addr), null);
  assert.equal(target("genmirror.peacockos.org:443").port, 443);
});

test("Both hosts restrict mirror fetches to channel and blueprint paths", () => {
  for (const path of [
    "/edge/devices.toml.sig",
    "/edge/images/prp/xiaomi-daisy/0.0.48-1/prp-xiaomi-daisy-recovery.img",
    "/blueprints/edge/index.toml",
  ]) {
    assert.ok(validMirrorPath(path));
  }
  for (const path of [
    "/edge/../",
    "//other.host/edge/",
    "/edge/%2e%2e/",
    "/native/index.toml",
  ]) {
    assert.equal(validMirrorPath(path), false);
  }
});
