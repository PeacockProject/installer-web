import { server } from "../server.js";
import { chromium } from "playwright";
import { connect } from "node:net";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { packet } from "../src/streams.js";
import assert from "node:assert/strict";

server.listen(0, "127.0.0.1");
await once(server, "listening");
const base =
  process.env.INSTALLER_URL ?? "http://127.0.0.1:" + server.address().port;
const temp = mkdtempSync(tmpdir() + "/installer-web-");
const binary = temp + (process.platform === "win32" ? "/phone.exe" : "/phone");
execFileSync("go", ["build", "-o", binary, "./tests/phone"]);
const phone = spawn(binary, [], {
  stdio: ["ignore", "pipe", "inherit"],
});
const ports = JSON.parse((await once(phone.stdout, "data"))[0].toString());
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  for (const protocol of [1, 2]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e);
      console.error(e);
    });
    let refuseSetup = protocol === 2;
    const sockets = new Map();
    const push = (id, op, data) =>
      page
        .evaluate(
          (data) => window.incoming(data),
          Array.from(packet(id, op, data)),
        )
        .catch(() => {});
    await page.exposeFunction("send", async (bytes) => {
      const b = Buffer.from(bytes),
        id = b.readUInt32LE(0),
        op = b[4];
      if (op === 1) {
        if (refuseSetup) return push(id, 3);
        const c = connect(ports[protocol - 1], "127.0.0.1");
        sockets.set(id, c);
        c.once("connect", () => push(id, 1));
        c.on("data", (data) => {
          for (let i = 0; i < data.length; i += 16376)
            push(id, 2, data.subarray(i, i + 16376));
        });
        c.on("close", () => push(id, 3));
        c.on("error", () => c.destroy());
      }
      if (op === 2) sockets.get(id).write(b.subarray(7, 7 + b.readUInt16LE(5)));
      if (op === 3) sockets.get(id)?.destroy();
    });
    await page.addInitScript((protocol) => {
      const alt = {
        interfaceSubclass: 80,
        interfaceProtocol: protocol,
        interfaceClass: 255,
        alternateSetting: 0,
        endpoints: [
          { direction: "in", type: "bulk", endpointNumber: 2 },
          { direction: "out", type: "bulk", endpointNumber: 1 },
        ],
      };
      const cfg = {
        configurationValue: 1,
        interfaces: [{ interfaceNumber: 0, alternate: alt, alternates: [alt] }],
      };
      let stream;
      const reader = new ReadableStream({
        start(c) {
          stream = c;
        },
      }).getReader();
      window.incoming = (b) =>
        stream.enqueue(new DataView(Uint8Array.from(b).buffer));
      let stalled = true;
      const d = {
        serialNumber: "test",
        configuration: cfg,
        configurations: [cfg],
        open: async () => {},
        close: async () => {
          if (stalled) {
            stalled = false;
            return new Promise(() => {});
          }
          navigator.usb.dispatchEvent(
            Object.assign(new Event("disconnect"), { device: d }),
          );
        },
        claimInterface: async () => {
          if (stalled) return new Promise(() => {});
        },
        async transferOut(n, b) {
          await window.send(Array.from(b));
          return { status: "ok", bytesWritten: b.length };
        },
        async transferIn() {
          return { status: "ok", data: (await reader.read()).value };
        },
      };
      Object.defineProperty(navigator, "usb", {
        value: Object.assign(new EventTarget(), {
          requestDevice: async () => d,
        }),
      });
    }, protocol);
    page.setDefaultTimeout(12000);
    try {
      if (protocol === 2) {
        await page.route("https://kali.download/kali/pool/test.deb", (route) =>
          route.abort(),
        );
        await page.route(
          "**/packages/http.kali.org/kali/pool/test.deb",
          (route) => {
            assert.equal(route.request().headers().range, "bytes=4096-");
            return route.fulfill({
              status: 206,
              headers: { "Content-Range": "bytes 4096-2101247/2101248" },
              body: Buffer.alloc(2 ** 21, Buffer.from([0, 255])),
            });
          },
        );
      }
      await page.goto(base);
      await page.getByText("Select phone", { exact: true }).click();
      await page
        .locator(".check-result")
        .filter({ hasText: "WinUSB" })
        .waitFor();
      await page.getByText("Select phone", { exact: true }).click();
      if (protocol === 1) {
        await page.getByText("Recovery connected", { exact: true }).waitFor();
        await page
          .getByRole("heading", { name: "Browser test phone" })
          .waitFor();
      } else {
        const retry = page.getByRole("button", {
          name: "Try again",
          exact: true,
        });
        await retry.waitFor();
        assert.equal(await page.locator("input[name=code]").count(), 0);
        refuseSetup = false;
        await retry.click();
        await page.locator("input[name=code]").fill("123456");
        await page.getByText("Pair phone", { exact: true }).click();
        await page
          .getByRole("button", { name: "Share internet over USB" })
          .click();
        await page
          .getByText("Configuring your device", { exact: true })
          .waitFor();
        await page
          .getByText("Installing your desktop", { exact: true })
          .waitFor();
        await page.getByRole("button", { name: "Start PeacockOS" }).click();
        await page
          .getByRole("heading", { name: "PeacockOS is ready" })
          .waitFor();
        assert.equal(
          await page.getByText(/Pair again|Couldn’t reach setup/).count(),
          0,
        );
        assert.equal(
          await page.evaluate(() =>
            window.dispatchEvent(
              new Event("beforeunload", { cancelable: true }),
            ),
          ),
          true,
        );
      }
      assert.deepEqual(errors, []);
      console.log(
        protocol === 1
          ? "SSH recovery connected"
          : "TLS setup paired and completed",
      );
    } catch (e) {
      console.error(await page.locator("body").innerText());
      throw e;
    } finally {
      await page.close();
      for (const c of sockets.values()) c.destroy();
    }
  }
} finally {
  server.close();
  phone.kill();
  await browser.close();
  rmSync(temp, { recursive: true });
}
