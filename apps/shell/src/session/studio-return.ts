import { isPlainObject } from "@opendesignai/contracts";
import {
  studioGame,
  studioMotion,
  studioSettings,
  type StudioApp,
} from "../../../../registry/studio.ts";
import { motionGuestPage } from "../routing/motion.ts";
import { sessionApi } from "./api.ts";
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

  function handoff(uncertain = false) {
    if (!navigator.onLine) return "retry";
    if (
      motion
        ? motionGuestPage(location)
        : !/^\/editor(?:\/|$)/u.test(location.pathname.slice(binding.mountBase.length)) &&
          !location.hash.startsWith("#project/") &&
          !new URLSearchParams(location.search).has("project")
    )
      return "manual";
    if (uncertain) return "retry";
    const path = location.pathname + location.search + location.hash;
    if (motionReturn(path, binding) !== path) return "manual";
    const stamp = sessionStamp(storage);
    const nonce = crypto.randomUUID();
    try {
      if (!stamp || recent() || browserStorage("local").getItem(optOut) === "1") return "manual";
      storage.set(handoffAt, String(Date.now()), "session");
      storage.set(pending, JSON.stringify({ app, path, stamp, nonce, phase: legacy }), "session");
    } catch {
      return "manual";
    }
    const params = new URLSearchParams({ returnTo: binding.home + legacy + "&attempt=" + nonce });
    location.assign(studioGame.services.auth + "/legacy-handoff/start?" + params);
    return "redirect";
  }

  async function resume(summary: SessionSummary, signal: AbortSignal, optedOut: () => boolean) {
    const search = location.search;
    const params = new URLSearchParams(search);
    const phase = "?od_studio_resume=" + params.get("od_studio_resume");
    if (location.pathname !== binding.home || (phase !== legacy && phase !== silent)) return;
    try {
      const raw = storage.get(pending, "session");
      if (!raw || !recent()) return;
      const value: unknown = JSON.parse(raw);
      if (
        !isPlainObject(value) ||
        value.app !== app ||
        value.phase !== phase ||
        params.getAll("od_studio_resume").length !== 1 ||
        (phase === legacy &&
          (typeof value.nonce !== "string" ||
            params.getAll("attempt").length !== 1 ||
            params.get("attempt") !== value.nonce)) ||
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
        location.search === search;
      if (!current() || summary.account.state === "unavailable") return "retry";
      const signedIn = summary.account.state === "signed-in";
      const peer = motion ? studioGame : studioMotion;
      const other = await sessionApi(peer.services.product, peer.services.auth).summary(
        true,
        signal,
      );
      if (!current() || other.account.state === "unavailable") return "retry";
      const owner = other.appUserId;
      if (
        (other.account.state === "signed-in" && !owner) ||
        (value.owner && value.owner !== owner) ||
        (signedIn && owner && owner !== summary.appUserId)
      )
        return "retry";
      const errors = params.getAll("error");
      if (errors.length && (errors.length !== 1 || errors[0] !== "no_session")) return "retry";
      if (!signedIn && phase === legacy) {
        storage.set(pending, JSON.stringify({ app, path, stamp, owner, phase: silent }), "session");
        location.assign(studioSilentUrl(app));
        return "redirect";
      }

      if (signedIn) storage.set("auth.studio-login." + app, "login", "session");
      const destination = new URL(path, location.origin);
      if (
        phase === legacy &&
        signedIn &&
        !motion &&
        !errors.length &&
        /^#og_carry=[A-Za-z0-9_-]{1,32768}$/u.test(location.hash)
      )
        destination.hash += (destination.hash ? "&" : "") + location.hash.slice(1);
      const retry =
        !signedIn &&
        phase === silent &&
        (params.getAll("result").length !== 1 || params.get("result") !== "miss");
      storage.set(
        resumed,
        (retry ? "retry:" : "") + destination.pathname + destination.search + destination.hash,
        "session",
      );
      clear();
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
    if (!recent()) return false;
    const here = location.pathname + location.search + location.hash;
    return path === "retry:" + here ? "retry" : path === here;
  }
  return { handoff, resume, clear, returned };
}
