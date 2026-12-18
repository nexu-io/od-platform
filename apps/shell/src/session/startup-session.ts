import { isPlainObject } from "@opendesignai/contracts";
import { subscribeReleaseMismatch } from "@opendesignai/shell-sdk";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { editorProject, motionExit } from "../routing/motion.ts";
import { requestService } from "../service.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { intentGeneration } from "./sync.ts";

export const changeKey = "om:account-change";
export const pending = "ogsd.logoutPending.v1";
export const optOut = "om_od_silent_signin_opt_out";

export const switchKey = "om:account-switch-pending";

export function switchRemaining(store: Storage) {
  const raw = store.getItem(switchKey);
  if (!raw) return 0;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // fail-open: A malformed host marker must not invalidate the session stamp.
    return 0;
  }
  if (
    !isPlainObject(value) ||
    value.v !== 1 ||
    typeof value.id !== "string" ||
    !value.id ||
    (value.via !== "switch" && value.via !== "login") ||
    typeof value.at !== "number" ||
    !Number.isSafeInteger(value.at)
  )
    return 0;
  const age = Date.now() - value.at;
  return age < 0 ? 0 : Math.max(0, 30_000 - age);
}

const startup = Symbol.for("od.shell.session.request");

type StartupDocument = Document & {
  [startup]?: (signal?: AbortSignal) => Promise<Response | null> | undefined;
};

export type LoginChange = { before: string | null; after: string };

export function sessionStamp(storage: ShellStorage, login?: LoginChange) {
  try {
    const local = browserStorage("local");
    const generation = intentGeneration(storage);
    if (!generation || local.getItem(pending) || switchRemaining(local)) return;
    const revision = local.getItem(changeKey);
    if (login && revision !== login.after) return;
    return JSON.stringify([
      login ? login.before : revision,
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
  const generation = sessionStamp(storage);
  if (!generation) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const stop = subscribeReleaseMismatch(cancel);
  if (controller.signal.aborted) {
    stop();
    return;
  }
  const changed = () => {
    if (sessionStamp(storage) !== generation) cancel();
  };
  const detach = () => {
    delete doc[startup];
    window.removeEventListener("pagehide", cancel);
    window.removeEventListener("storage", changed);
  };
  controller.signal.addEventListener("abort", detach, { once: true });
  controller.signal.addEventListener("abort", stop, { once: true });
  window.addEventListener("storage", changed);
  window.addEventListener("pagehide", cancel, { once: true });
  const request = requestService(prefix + "/session", { signal: controller.signal });
  doc[startup] = (signal) => {
    const current = location.pathname + location.search + location.hash;
    if (
      !signal ||
      signal.aborted ||
      motionExit(mount, current, current) ||
      editorProject(mount, current) !== editorProject(mount, href) ||
      sessionStamp(storage) !== generation
    ) {
      cancel();
      return;
    }
    controller.signal.removeEventListener("abort", detach);
    detach();
    signal.addEventListener("abort", cancel, { once: true });
    return request.then((response) => (controller.signal.aborted ? null : response)).finally(stop);
  };
}

export function takeSessionRequest(doc: StartupDocument, signal?: AbortSignal) {
  return doc[startup]?.(signal);
}
