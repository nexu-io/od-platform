import { subscribeReleaseMismatch } from "@opendesignai/shell-sdk";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { motionExit } from "../routing/motion.ts";
import { requestService } from "../service.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { intentGeneration } from "./sync.ts";

export const changeKey = "om:account-change";
export const pending = "ogsd.logoutPending.v1";
export const optOut = "om_od_silent_signin_opt_out";

const startup = Symbol.for("od.shell.session.request");

type StartupDocument = Document & {
  [startup]?: (signal?: AbortSignal) => Promise<Response | null> | undefined;
};

function stamp(storage: ShellStorage) {
  try {
    const local = browserStorage("local");
    const generation = intentGeneration(storage);
    if (!generation || local.getItem(pending)) return;
    return JSON.stringify([
      local.getItem(changeKey),
      local.getItem(optOut),
      storage.get("auth.sync"),
      generation.id,
    ]);
  } catch {
    // fail-open: unreadable storage defers the check to the normal session lifecycle.
    return;
  }
}

export function startSessionRequest(doc: StartupDocument, storage: ShellStorage) {
  const prefix = motionMount.shellAssetPrefix;
  if (!doc.querySelector(`script[type="module"][src^="${prefix}/assets/"]`)) return;
  const mount = {
    ...motionMount,
    serviceBase: motionMount.servicePrefix,
    exitOrigin: location.origin,
  };
  const href = location.pathname + location.search + location.hash;
  if (motionExit(mount, href, href) || doc[startup]) return;
  const generation = stamp(storage);
  if (!generation) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const stop = subscribeReleaseMismatch(cancel);
  const request = requestService(prefix + "/session", { signal: controller.signal });
  const changed = () => {
    if (stamp(storage) !== generation) cancel();
  };
  window.addEventListener("storage", changed);
  window.addEventListener("pagehide", cancel, { once: true });
  doc[startup] = (signal) => {
    delete doc[startup];
    window.removeEventListener("pagehide", cancel);
    window.removeEventListener("storage", changed);
    if (!signal || controller.signal.aborted || stamp(storage) !== generation) {
      cancel();
      stop();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
    return request.finally(stop);
  };
}

export function takeSessionRequest(doc: StartupDocument, signal?: AbortSignal) {
  return doc[startup]?.(signal);
}
