// Explicit live mirror test. USB is replaced before any installer code runs.
import { chromium } from "playwright";
import { server } from "../server.js";
import { once } from "node:events";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const page = await browser.newPage();
page.on("pageerror", console.error);
try {
  await page.addInitScript(() => {
    const alt = {
      interfaceSubclass: 66,
      interfaceProtocol: 3,
      interfaceClass: 255,
      alternateSetting: 0,
      endpoints: [
        { direction: "in", type: "bulk", endpointNumber: 1 },
        { direction: "out", type: "bulk", endpointNumber: 2 },
      ],
    };
    const cfg = {
      configurationValue: 1,
      interfaces: [{ interfaceNumber: 0, alternate: alt, alternates: [alt] }],
    };
    const replies = [];
    let remaining = 0,
      stage = 0;
    window.writes = [];
    const usb = new EventTarget();
    const device = {
      get serialNumber() {
        return stage ? "MinKernel-msm8953" : "stock";
      },
      configuration: cfg,
      configurations: [cfg],
      open: async () => {},
      close: async () => {
        if (window.stall) return new Promise(() => {});
      },
      claimInterface: async () => {},
      transferOut: async (n, b) => {
        if (window.stall === "write") return new Promise(() => {});
        if (remaining) {
          remaining -= b.length;
          if (!remaining) replies.push("OKAY");
        } else {
          const cmd = new TextDecoder().decode(b);
          if (cmd.startsWith("download:")) {
            remaining = parseInt(cmd.slice(9), 16);
            replies.push("DATA" + cmd.slice(9));
          } else if (cmd.startsWith("flash:")) {
            window.writes.push(cmd);
            replies.push("OKAY");
          } else if (cmd.startsWith("reboot")) {
            replies.push("OKAY");
            stage++;
            setTimeout(
              () =>
                usb.dispatchEvent(
                  Object.assign(new Event("disconnect"), { device }),
                ),
              10,
            );
          } else {
            const a =
              {
                "getvar:product": stage ? "OKAYMinKernel" : "OKAYdaisy",
                "getvar:unlocked":
                  location.hash === "#locked" ? "OKAYno" : "OKAYyes",
                "getvar:is-userspace": "OKAYno",
                "getvar:minkernel-device": "OKAYdaisy",
                "getvar:minkernel-version": "OKAY0.0.22",
                "oem installedprp": "FAILno prp",
                "oem installedos": "FAILno bootable os",
              }[cmd] || "FAILunknown";
            replies.push(a);
          }
        }
        return { status: "ok", bytesWritten: b.length };
      },
      transferIn: async () => {
        if (window.stall === "read") {
          replies.shift();
          return new Promise(() => {});
        }
        return {
          status: "ok",
          data: new DataView(new TextEncoder().encode(replies.shift()).buffer),
        };
      },
    };
    Object.defineProperty(navigator, "usb", {
      value: Object.assign(usb, { requestDevice: async () => device }),
    });
  });
  const url =
    process.env.INSTALLER_URL ?? "http://127.0.0.1:" + server.address().port;
  await page.goto(url + "#locked");
  for (const [stall, message] of [
    ["write", "Sending"],
    ["read", "Waiting for"],
  ]) {
    await page.evaluate((mode) => (window.stall = mode), stall);
    await page.getByRole("button", { name: "Select phone" }).click();
    await page
      .getByText(message + " fastboot getvar:product timed out.", {
        exact: false,
      })
      .waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Select phone" }).isEnabled(),
      true,
    );
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    console.log("Recovered from stalled fastboot " + stall);
  }
  await page.evaluate(() => (window.stall = null));
  await page.getByRole("button", { name: "Select phone" }).click();
  const instructions = page.getByText("Show unlock instructions");
  await instructions.waitFor();
  assert.match(
    await page.locator("body").innerText(),
    /development only.*no warranty.*erases all phone data/s,
  );
  const steps = page.locator("details .steps");
  assert.equal(await steps.isVisible(), false);
  await instructions.click();
  assert.equal(await steps.isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.goto("about:blank");
  await page.goto(url);
  for (const [action, result] of [
    ["Flash MinKernel", "MinKernel flashed"],
    ["Install PRP recovery", "PRP recovery flashed"],
  ]) {
    await page.getByRole("button", { name: "Select phone" }).click();
    await page.getByRole("button", { name: action, exact: true }).click();
    const dialog = page.getByRole("dialog");
    assert.match(await dialog.innerText(), /development only.*no warranty/s);
    const before = await page.evaluate(() => window.writes.slice());
    await dialog.getByRole("button", { name: "Cancel" }).click();
    assert.deepEqual(await page.evaluate(() => window.writes), before);
    await page.getByRole("button", { name: action, exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: action, exact: true })
      .click();
    await page
      .getByRole("heading", { name: result })
      .waitFor({ timeout: 300000 });
    await page.waitForTimeout(200);
    console.log(result + " on simulated USB");
  }
  assert.deepEqual(await page.evaluate(() => window.writes), [
    "flash:boot_a",
    "flash:recovery",
  ]);
} catch (e) {
  console.error(await page.locator("body").innerText());
  throw e;
} finally {
  await browser.close();
  server.close();
}
