import { devices, flavors } from "./mirror.js";
import {
  check,
  finishSetup,
  current,
  start,
  cancel,
  boot,
  recovery,
  onEvent,
} from "./usb.js";
import { invoke as callApp } from "./streams.js";
export { onEvent };
export { GetLog } from "./usb.js";
export const GetDeviceState = async () => current();
export const CheckDevice = check;
export const CatalogDevices = () => devices();
export const RefreshCatalog = () => devices(true);
export const CatalogFlavors = flavors;
export const StartFlashPRP = (port) => start(port, "prp");
export const StartFlashMinkernel = (port) => start(port, "minkernel");
export const StartUpdateMinkernel = (port, installed, latest) =>
  start(port, "minkernel-update", installed, latest);
export const CancelTask = cancel;
export const GetPRPRecoveryInfo = recovery;
export const RebootPRPRecovery = (port) => boot(port, true);
export const ContinueMinkernelBoot = (port) => boot(port, false);
export function parseJSONPayload(payload, fallback = null) {
  if (payload == null) return fallback;
  if (typeof payload === "object") return payload;
  try {
    return JSON.parse(String(payload));
  } catch (_err) {
    return fallback;
  }
}

export function onJSON(name, cb) {
  return onEvent(name, (payload) => {
    const parsed = parseJSONPayload(payload, null);
    if (parsed != null) cb(parsed);
  });
}

export function onText(name, cb) {
  return onEvent(name, (payload) => {
    if (payload == null) return;
    cb(typeof payload === "string" ? payload : String(payload));
  });
}

export const PRPConnect = async () => {
  const real = await callApp("PRPConnect");
  if (real && typeof real === "object") return real;
  throw new Error("Couldn't connect to the recovery session.");
};

export const PRPDisconnect = async () => {
  await callApp("PRPDisconnect");
};

export const PRPAnswerPrompt = async (id, result) => {
  const resultJSON =
    typeof result === "string" ? result : JSON.stringify(result || {});
  await callApp("PRPAnswerPrompt", id || "", resultJSON);
};

export const PRPState = async () => {
  const real = await callApp("PRPState");
  return real && typeof real === "object" ? real : null;
};

export const PRPListTargets = async () => {
  const real = await callApp("PRPListTargets");
  return Array.isArray(real) ? real : [];
};

export const PRPListFlavors = async () => {
  const real = await callApp("PRPListFlavors");
  return real && typeof real === "object" ? real : null;
};

export const PRPProxyStatus = async () => {
  const real = await callApp("PRPProxyStatus");
  if (real && typeof real === "object") return real;
  return { active: false, proxyUrl: "" };
};

export const PRPStartInstall = async (cfg) => {
  const cfgJSON = typeof cfg === "string" ? cfg : JSON.stringify(cfg || {});
  const real = await callApp("PRPStartInstall", cfgJSON);
  if (typeof real === "string" && real) return real;
  throw new Error("The installer didn't start. Try again.");
};

export const PRPCancelInstall = async (taskID) => {
  await callApp("PRPCancelInstall", taskID || "");
};

export const PRPTaskLogs = async (taskID, sinceSeq = 0) => {
  const real = await callApp("PRPTaskLogs", taskID || "", sinceSeq || 0);
  if (real && typeof real === "object") return real;
  return { lines: [], nextSeq: sinceSeq || 0 };
};

export const PRPSetDefaultFlavor = async (name) => {
  await callApp("PRPSetDefaultFlavor", name || "");
};

export const PRPAddFlavor = async (name) => {
  const real = await callApp("PRPAddFlavor", name || "");
  if (typeof real === "string" && real) return real;
  throw new Error("The flavor couldn't be added. Try again.");
};

export const PRPRemoveFlavor = async (name, newDefault) => {
  const real = await callApp("PRPRemoveFlavor", name || "", newDefault || "");
  if (typeof real === "string" && real) return real;
  throw new Error("The flavor couldn't be removed. Try again.");
};

export const PRPNetworkScan = async (country) => {
  const real = await callApp("PRPNetworkScan", country || "");
  if (real && typeof real === "object") return real;
  return { networks: [], count: 0 };
};

export const PRPNetworkConnect = async (ssid, psk, country) => {
  await callApp("PRPNetworkConnect", ssid || "", psk || "", country || "");
};

export const PRPReboot = async (target) => {
  await callApp("PRPReboot", target || "system");
};

export const PRPTerminalOpen = async (cols, rows) => {
  const real = await callApp("PRPTerminalOpen", cols || 80, rows || 24);
  return real && typeof real === "object" ? real : null;
};

export const PRPTerminalWrite = async (id, dataBase64) => {
  await callApp("PRPTerminalWrite", id || "", dataBase64 || "");
};

export const PRPTerminalResize = async (id, cols, rows) => {
  await callApp("PRPTerminalResize", id || "", cols || 80, rows || 24);
};

export const PRPTerminalClose = async (id) => {
  await callApp("PRPTerminalClose", id || "");
};

export const OOBEFingerprint = () => callApp("OOBEFingerprint");
export const OOBEConnect = (code) => callApp("OOBEConnect", code);
export const OOBEDisconnect = () => callApp("OOBEDisconnect");
export const OOBEPage = () => callApp("OOBEPage");
export const OOBEAnswer = (revision, action, values) =>
  action === "finish" ? finishSetup(revision, values) : callApp("OOBEAnswer", revision, action, values);
