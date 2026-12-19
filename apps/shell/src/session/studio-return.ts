import { isPlainObject } from "@opendesignai/contracts";
import {
  studioGame,
  studioMotion,
  studioSettings,
  type StudioApp,
} from "../../../../registry/studio.ts";
import { motionGuestPage } from "../routing/motion.ts";
import { readResponse, requestService } from "../service.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { motionReturn } from "./mounted-session.ts";
import type { SessionSummary } from "./session-types.ts";
import { optOut, sessionStamp } from "./startup-session.ts";
import { studioSilentUrl } from "./silent.ts";

const handoffAt = "auth.studio-handoff-at";
const pending = "auth.studio-handoff";
const resumed = "auth.studio-resumed";
const cooldown = 10 * 60_000;
const legacy = "?od_studio_resume=legacy";
const silent = "?od_studio_resume=silent";

export function studioReturn(app: StudioApp, storage: ShellStorage) {
  const binding = studioSettings(app, globalThis.location?.origin);
  const motion = app === studioMotion.studio;
  function recent() {
    const timestamp = storage.get(handoffAt, "session");
    const age = Date.now() - Number(timestamp);
    return timestamp !== null && age >= 0 && age < cooldown;
  }

  function clear() {
    storage.remove(pending, "session");
  }

  function handoff() {
    if (!navigator.onLine) return "retry";
    if (
      motion
        ? motionGuestPage(location)
        : !/^\/editor(?:\/|$)/u.test(location.pathname.slice(binding.mountBase.length)) &&
          !location.hash.startsWith("#project/") &&
          !new URLSearchParams(location.search).has("project")
    )
      return "manual";
    const path = location.pathname + location.search + location.hash;
    if (motionReturn(path, binding) !== path) return "manual";
    const stamp = sessionStamp(storage);
    try {
      if (!stamp || recent() || browserStorage("local").getItem(optOut) === "1") return "manual";
      storage.set(handoffAt, String(Date.now()), "session");
      storage.set(pending, JSON.stringify({ app, path, stamp, phase: legacy }), "session");
    } catch {
      return "manual";
    }
    const params = new URLSearchParams({ returnTo: binding.home + legacy });
    location.assign(studioGame.services.auth + "/legacy-handoff/start?" + params);
    return "redirect";
  }

  async function resume(summary: SessionSummary, signal: AbortSignal, optedOut: () => boolean) {
    const phase = location.search;
    if (location.pathname !== binding.home || (phase !== legacy && phase !== silent)) return;
    try {
      const raw = storage.get(pending, "session");
      if (!raw || !recent()) return;
      const value: unknown = JSON.parse(raw);
      if (
        !isPlainObject(value) ||
        value.app !== app ||
        value.phase !== phase ||
        typeof value.path !== "string" ||
        motionReturn(value.path, binding) !== value.path ||
        typeof value.stamp !== "string"
      )
        return;
      const { path, stamp } = value;
      const current = () =>
        !signal.aborted &&
        window.parent === window &&
        navigator.onLine &&
        !optedOut() &&
        stamp === sessionStamp(storage) &&
        browserStorage("local").getItem(optOut) !== "1" &&
        storage.get(pending, "session") === raw &&
        location.pathname === binding.home &&
        location.search === phase;
      if (!current() || summary.account.state === "unavailable") return "retry";
      const signedIn = summary.account.state === "signed-in";
      let owner = value.owner;
      if (motion) {
        const response = await requestService(studioGame.services.auth + "/me", { signal });
        const game = await readResponse(response);
        if (!current()) return "retry";
        if (
          response?.status === 200 &&
          isPlainObject(game) &&
          game.authenticated === true &&
          isPlainObject(game.user) &&
          typeof game.user.appUserId === "string" &&
          game.user.appUserId
        ) {
          if (owner && owner !== game.user.appUserId) return "retry";
          owner = game.user.appUserId;
        } else if (
          owner ||
          !(
            response?.status === 401 ||
            (response?.ok && isPlainObject(game) && game.authenticated === false)
          )
        )
          return "retry";
        if (signedIn && owner && owner !== summary.appUserId) return "retry";
      }
      if (!signedIn && phase === legacy && !location.hash) {
        storage.set(pending, JSON.stringify({ app, path, stamp, owner, phase: silent }), "session");
        location.assign(studioSilentUrl(app));
        return "redirect";
      }
      storage.set(resumed, path, "session");
      clear();
      if (signedIn) storage.set("auth.studio-login." + app, "login", "session");
      const destination = new URL(path, location.origin);
      if (location.hash) destination.hash = location.hash;
      location.replace(destination.href);
      return "redirect";
    } catch {
      return "retry";
    }
  }

  function returned() {
    const path = storage.get(resumed, "session");
    if (!path) return false;
    storage.remove(resumed, "session");
    return recent() && path === location.pathname + location.search + location.hash;
  }
  return { handoff, resume, clear, returned };
}
