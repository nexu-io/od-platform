import { isPlainObject } from "@opendesignai/contracts";
import {
  studioGame,
  studioMotion,
  studioSettings,
  type StudioApp,
} from "../../../../registry/studio.ts";
import { readResponse, requestService } from "../service.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { motionReturn } from "./mounted-session.ts";
import { silentStudioSignIn } from "./silent.ts";

const handoffAt = "auth.studio-handoff-at";
const pending = "auth.studio-handoff";
const cooldown = 10 * 60_000;
type Reason = "login" | "logout" | "switch";

export function studioSession(app: StudioApp, storage: ShellStorage) {
  const binding = studioSettings(app, globalThis.location?.origin);
  const auth = binding.services.auth;
  const loginKey = "auth.studio-login." + app;
  let logoutPending = false;
  let channel: BroadcastChannel | undefined;

  function start(recheck: (reason: Reason) => void) {
    channel = new BroadcastChannel("od:session");
    channel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (
        !isPlainObject(data) ||
        Object.keys(data).length !== 3 ||
        data.type !== "od-session-changed" ||
        data.source !== "cloud"
      )
        return;
      const { reason } = data;
      if (reason === "login" || reason === "logout" || reason === "switch") recheck(reason);
    });
  }

  function announce(reason: Reason) {
    const send = channel?.postMessage.bind(channel);
    send?.({ type: "od-session-changed", source: "studio", reason });
  }

  function recent() {
    const timestamp = storage.get(handoffAt, "session");
    return timestamp !== null && Date.now() - Number(timestamp) < cooldown;
  }

  function markLogin(switching = false) {
    storage.set(loginKey, switching ? "switch" : "login", "session");
  }

  function completed() {
    const reason = storage.get(loginKey, "session");
    if (reason) storage.remove(loginKey, "session");
    if (storage.get(pending, "session") === app) {
      storage.remove(pending, "session");
      if (!reason && recent()) return "login";
    }
    if (reason === "login" || reason === "switch") return reason;
    return undefined;
  }

  function returnTo(path: string) {
    return motionReturn(path, binding);
  }

  function begin(signal: AbortSignal) {
    if (window.parent !== window || !navigator.onLine) return "retry";
    const url = new URL(location.href);
    const errors = url.searchParams.getAll("error");
    if (errors.length) {
      const returned = storage.get(pending, "session") === app && recent();
      if (returned) storage.remove(pending, "session");
      url.searchParams.delete("error");
      window.history.replaceState(window.history.state, "", url);
      if (!returned || errors.length !== 1 || errors[0] !== "no_session") return "retry";
      markLogin();
      const params = new URLSearchParams({
        returnTo: returnTo(url.pathname + url.search + url.hash),
      });
      location.assign(auth + "/login?" + params);
      return "redirect";
    }
    return silentStudioSignIn(app, signal);
  }

  function handoff() {
    if (!navigator.onLine) return "retry";
    const path = returnTo(location.pathname + location.search + location.hash);
    try {
      if (recent()) return storage.get(pending, "session") ? "retry" : "manual";
      storage.set(handoffAt, String(Date.now()), "session");
      storage.set(pending, app, "session");
    } catch {
      return "manual";
    }
    location.assign(auth + "/legacy-handoff/start?" + new URLSearchParams({ returnTo: path }));
    return "redirect";
  }

  return {
    start,
    announce,
    begin,
    handoff,
    beginLogout() {
      logoutPending = app === studioGame.studio;
    },
    async logout() {
      const result = await logoutProducts();
      if (result) logoutPending = false;
      return result;
    },
    logoutPending: () => logoutPending,
    accountReplaced() {
      logoutPending = false;
    },
    returnTo,
    markLogin,
    completed,
    cancel: () => storage.remove(loginKey, "session"),
    dispose: () => channel?.close(),
  };
}

async function logoutProducts() {
  let failed = false;
  for (const url of [studioGame.services.auth + "/logout", studioMotion.serviceBase + "/logout"]) {
    const response = await requestService(url, { method: "POST" });
    const body = await readResponse(response);
    if (response?.status !== 200 || !isPlainObject(body) || body.ok !== true) failed = true;
  }
  return failed ? null : Response.json({ ok: true });
}
