# PeacockOS web installer

The installer for [install.peacockos.org](https://install.peacockos.org) runs the Peacock UI, ADB, fastboot, recovery SSH and first-boot TLS clients in the browser. It needs no desktop companion. The web server serves signed mirror files and a limited download relay. It does not terminate SSH or the paired setup session.

## Run locally

Use Node 24.11+ and Go 1.25.5+ on Linux. From a clean checkout run

```sh
npm ci
npm run dev
```

Open the localhost URL in a desktop Chromium browser with WebUSB enabled. For a production build run

```sh
npm run build
ORIGIN=http://127.0.0.1:8080 npm start
```

Use the exact origin above for local relay testing. The build compiles Go to WebAssembly and copies the matching Go runtime. The fonts, animation, Lottie runtime, terminal and public verification key ship with the installer.

## Phone requirements

Use a USB data cable. Close desktop ADB, fastboot and other apps claiming the same USB interface. Linux may need udev permissions. Windows needs an appropriate USB driver for the vendor interface. Each mode can have a different USB identity, so select the phone again when prompted.

If recovery or first boot times out on Windows, open Device Manager and choose **View → Devices by connection**. Under the phone's composite USB device, check the vendor interface's **Properties → Details → Compatible Ids**. Look for `USB\Class_FF&SubClass_50&Prot_01` (recovery) or `USB\Class_FF&SubClass_50&Prot_02` (first boot). Only that child needs WinUSB. Leave the composite parent and RNDIS network adapter unchanged. If the driver is missing, use the desktop installer over RNDIS or install WinUSB for that child. Unplug and reconnect the phone before selecting it again.

1. Back up the phone. Unlocking the bootloader can erase user data. Start in Android with USB debugging enabled or in stock bootloader fastboot.
2. Confirm the device and boot partition before flashing MinKernel. Select MinKernel after reboot and review the recovery options. The app verifies the signed device and image indexes against the bundled Feather key, then checks image size and SHA-256 before sending bytes. It rechecks the selected device and bootloader before writing.
3. Select PRP recovery to choose the flavor and disk. The final install action erases the selected target. Keep the tab open and the phone plugged in until installation finishes.
4. Restart and select the phone in first boot. Compare the displayed fingerprint with the phone before entering its six-digit PIN. Follow the phone-owned pages and wait for configuration to finish.

WebUSB recovery requires [PRP 0.0.48](https://github.com/PeacockProject/PRP/commit/c1f246e) or later with FunctionFS enabled. First boot needs [peacock-netdbg 0.1.3](https://github.com/PeacockProject/peacock-ports/commit/3920ff6) and [peacock-oobe 0.3.2](https://github.com/PeacockProject/peacock-ports/commit/e94ead3) or later. These versions are published on genmirror’s edge channel. Older builds and RNDIS-only kernels can still use the on-device UI. Samsung Heimdall and emulator recipes are outside the fastboot path.

## Deploy with Wrangler

Use Wrangler 4 and a Cloudflare account with access to the peacockos.org zone.

```sh
npm ci
wrangler whoami
npm run deploy
```

The deploy script builds and deploys the Worker and static assets on install.peacockos.org. The Worker streams signed downloads through /mirror and connects the USB download relay to approved hosts over outbound TCP. The relay limits new connections to 240 per ten seconds per client IP at the edge. The node server and Worker share the same mirror rules in mirrors.js.

Run `npm run test:relay` to check the deployed WebSocket relay with an HTTPS catalog request. To run the browser tests against production with simulated USB, set INSTALLER_URL=https://install.peacockos.org before running the test commands below.

## WebUSB package downloads

The browser receives package requests through the paired OOBE or recovery tunnel. For HTTP GET and HEAD requests matching the fixed archive paths in `packages.js`, it tries the HTTPS mirror directly without credentials. If CORS blocks access, the browser uses the same-origin `/packages/<host>/<path>` endpoint. The server passes through the upstream response stream, keeping large downloads out of the WebSocket relay. Both paths support range requests and conditional downloads. Package signature verification stays on the phone.

Kali HTTP requests use `kali.download`. The browser remembers failed direct attempts for the page lifetime. Keep the allowed HTTPS origins in `public/_headers` and `server.js` in sync with the host mappings. The package endpoint uses Princeton’s public Fedora mirror for the Fedora Linux tree. It rejects redirects and HTML challenge pages and only forwards range and cache validators.

HTTPS CONNECT tunnels and other unmatched requests still use `/relay`. These are subject to the Worker CPU budget and the exact mirror list in `mirrors.js`. A distribution configured with HTTPS sources may therefore still fail on large transfers. The desktop GUI uses the computer's own network connection.

## Self-host with Docker

Point install.peacockos.org at the host and allow inbound TCP ports 80 and 443. Start the production services with

```sh
docker compose up -d --build
```

Caddy provisions TLS and forwards HTTP and WebSocket requests to the Node service. Persist the certificates volume. With an existing HTTPS reverse proxy, use the Node service alone and forward all paths including WebSocket upgrades. Set ORIGIN to the exact public origin if it differs from https://install.peacockos.org. The Node process defaults to loopback port 8080 outside Docker.

The server needs outbound HTTPS to genmirror.peacockos.org and web access to the distribution mirrors listed in mirrors.js. The /mirror endpoint serves only channel and blueprint paths. The /relay endpoint accepts WebSocket upgrades from the configured origin for approved host and port pairs. It carries package traffic, including HTTPS tunnels from the phone. Use per-client connection and bandwidth limits at the edge. Origin checks alone do not authenticate clients. Add new mirror or redirect hosts to the allowlist after review.

## Protocol

The browser uses the desktop app's Go clients from Peacock commit f883b9a, adapted for WebAssembly. A vendor-specific FunctionFS interface coexists with RNDIS. Class 0xff, subclass 0x50, protocol 1 carries PRP SSH. Protocol 2 carries the OOBE banner and TLS. Each connects to one fixed phone service. A short USB packet ends each transfer. The header contains a little-endian 32-bit stream ID, one operation byte (open 1, data 2, close 3, reset 4), and a little-endian 16-bit payload length. Up to 16,376 bytes follow. A zero pad byte avoids exact multiples of 64. Multiple OOBE download tunnels share the interface.

PRP generates a fresh SSH host key on boot. The browser pins it for the selected USB session and runs the existing prpd session command. OOBE compares the certificate fingerprint before sending the PIN. ADB credentials stay in browser storage.

## Verify

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
npm run test:mirror
```

Set CHROMIUM to use a system browser. Browser tests replace the USB device before loading the app. The recovery and setup tests use ephemeral local SSH and TLS servers. The mirror test downloads real signed Mi A2 Lite images and checks the simulated writes to boot_a and recovery. Neither test writes to hardware. Before release, test enumeration, driver claims, reboot timing, flash, installation and first boot on each supported handset.
