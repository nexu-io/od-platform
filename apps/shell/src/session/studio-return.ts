import { isPlainObject } from "@opendesignai/contracts";
import {
  studioGame,
  studioMotion,
  studioSettings,
  type StudioApp,
} from "../../../../registry/studio.ts";
import { motionGuestPage } from "../routing/motion.ts";
import { sessionApi, optional } from "./api.ts";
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

  function cancel() {
    clear();
    storage.remove(resumed, "session");
  }

  function clearLegacyFlag() {
    if (storage.get(pending, "session") === app) clear();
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
      if (recent()) return storage.get(pending, "session") ? "retry" : "manual";
      if (!stamp || browserStorage("local").getItem(optOut) === "1") return "manual";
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
    const peer = motion ? studioGame : studioMotion;
    const saved = optional(() => storage.get(resumed, "session"));
    if (saved) {
      const here = location.pathname + location.search + location.hash;
      try {
        const record: unknown = JSON.parse(saved);
        if (isPlainObject(record) && record.path === here && recent()) {
          if (summary.account.state === "unavailable") return "retry";
          if (
            record.stamp !== sessionStamp(storage) ||
            (record.owner && record.owner !== summary.appUserId) ||
            (summary.account.state === "signed-in" &&
              record.peerOwner &&
              record.peerOwner !== summary.appUserId)
          ) {
            storage.remove("auth.studio-login." + app, "session");
            return "choose";
          }
          if (record.retry && !record.offered) {
            storage.set(resumed, JSON.stringify({ ...record, offered: true }), "session");
            return "retry";
          }
          if (record.retry) {
            const other = await sessionApi(peer.services.product, peer.services.auth).summary(
              true,
              signal,
            );
            if (
              signal.aborted ||
              storage.get(resumed, "session") !== saved ||
              record.stamp !== sessionStamp(storage) ||
              here !== location.pathname + location.search + location.hash ||
              other.account.state === "unavailable" ||
              (record.peerOwner && other.appUserId && record.peerOwner !== other.appUserId) ||
              (other.account.state === "signed-in" &&
                (!other.appUserId ||
                  (summary.account.state === "signed-in" && other.appUserId !== summary.appUserId)))
            )
              return "retry";
          }
          storage.remove(resumed, "session");
          if (record.retry && summary.account.state === "signed-out") return;
          return "restored";
        }
        storage.remove(resumed, "session");
      } catch {
        return "retry";
      }
    }
    const { search, hash } = location;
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
        typeof value.nonce !== "string" ||
        params.getAll("attempt").length !== 1 ||
        params.get("attempt") !== value.nonce ||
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
        location.search === search &&
        location.hash === hash;
      if (!current() || summary.account.state === "unavailable") return "retry";
      const signedIn = summary.account.state === "signed-in";
      const other = await sessionApi(peer.services.product, peer.services.auth).summary(
        true,
        signal,
      );
      if (!current() || other.account.state === "unavailable") return "retry";
      const owner = other.appUserId;
      if (
        (other.account.state === "signed-in" && !owner) ||
        (value.owner && owner && value.owner !== owner) ||
        (signedIn && (owner ?? value.owner) && (owner ?? value.owner) !== summary.appUserId)
      )
        return "retry";
      const errors = params.getAll("error");
      const failed = errors.length > 0 && (errors.length !== 1 || errors[0] !== "no_session");
      if (!signedIn && phase === legacy && !failed) {
        const nonce = crypto.randomUUID();
        storage.set(
          pending,
          JSON.stringify({ app, path, stamp, owner, nonce, phase: silent }),
          "session",
        );
        storage.set(handoffAt, String(Date.now()), "session");
        location.assign(studioSilentUrl(app) + "&attempt=" + nonce);
        return "redirect";
      }

      if (signedIn) storage.set("auth.studio-login." + app, "login", "session");
      const destination = new URL(path, location.origin);
      if (
        phase === legacy &&
        signedIn &&
        !motion &&
        !errors.length &&
        /^#og_carry=[A-Za-z0-9_-]{1,32768}$/u.test(hash)
      )
        destination.hash += (destination.hash ? "&" : "") + hash.slice(1);
      const retry =
        !signedIn &&
        (failed ||
          (phase === silent &&
            (params.getAll("result").length !== 1 || params.get("result") !== "miss")));
      storage.set(
        resumed,
        JSON.stringify({
          path: destination.pathname + destination.search + destination.hash,
          stamp,
          owner: summary.appUserId,
          peerOwner: owner ?? value.owner,
          retry,
        }),
        "session",
      );
      clear();
      location.replace(destination.href);
      return "redirect";
    } catch {
      return "retry";
    }
  }

  return { handoff, resume, cancel, clearLegacyFlag };
}
