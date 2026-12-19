import { isPlainObject } from "@opendesignai/contracts";
import {
  studioGame,
  studioMotion,
  studioSettings,
  type StudioApp,
} from "../../../../registry/studio.ts";
import { readResponse, requestService } from "../service.ts";
import type { ShellStorage } from "../storage/preference.ts";
import {
  logoutOwner as encodeOwner,
  reviewStudioLogout,
  matchesCloudAccount,
  logoutStudio,
  clearLogoutTarget,
  logoutFailure,
} from "./studio-logout.ts";
import type { ReadSummary, SessionSummary } from "./session-types.ts";
import { motionGuestPage } from "../routing/motion.ts";
import { motionReturn } from "./mounted-session.ts";
import { accountState } from "./api.ts";
import { browserStorage } from "../storage/persistence.ts";
import { changeKey, type LoginChange, optOut, sessionStamp } from "./startup-session.ts";
import { silentStudioSignIn, syncAmrSession } from "./silent.ts";

const logoutOwnerKey = "auth.studio-game-logout";
const handoffAt = "auth.studio-handoff-at";
const pending = "auth.studio-handoff";
const attempted = "auth.studio-motion-amr-attempt";
const cooldown = 10 * 60_000;
type Reason = "login" | "logout" | "switch";

export function studioSession(
  app: StudioApp,
  storage: ShellStorage,
  motionPending?: () => boolean,
) {
  const binding = studioSettings(app, globalThis.location?.origin);
  const auth = binding.services.auth;
  const loginKey = "auth.studio-login." + app;
  let logoutOwner = app === studioGame.studio ? readOwner(storage) : null;
  let operation: AbortController | undefined;
  let retryLogout = false;

  function setLogoutOwner(id: string | null) {
    logoutOwner = id;
    try {
      if (id) storage.set(logoutOwnerKey, id, "session");
      else storage.remove(logoutOwnerKey, "session");
    } catch {
      // fail-open: the current document still enforces the lock when tab storage is blocked.
    }
  }

  async function reviewLogout(summary: SessionSummary, signal: AbortSignal) {
    if (!logoutOwner && !motionPending?.()) {
      if (!cloudChange || summary.account.state !== "signed-in") return;
      if (cloudChange === "signing_out") cloudChange = "changed";
      else if (
        cloudChange === "changed" &&
        (await matchesCloudAccount(summary.appUserId, signal))
      ) {
        if (!signal.aborted) cloudChange = undefined;
        return;
      }
      return {
        ...accountState("unavailable"),
        loading: false,
        pair: "unavailable" as const,
        message: "",
      };
    }
    const status = logoutOwner
      ? await reviewStudioLogout(logoutOwner, signal, summary)
      : summary.pair;
    if (signal.aborted) return;
    if (status === "changed") {
      setLogoutOwner(null);
      clearLogoutTarget(storage);
      return;
    }
    if (
      status === "logout_pending" &&
      logoutOwner === summary.account.user?.id &&
      summary.appUserId
    )
      setLogoutOwner(encodeOwner(summary) ?? logoutOwner);
    if (status !== "unavailable" && status !== "logout_pending") return;
    const unavailable = status === "unavailable";
    return {
      loading: false,
      pair: unavailable ? ("unavailable" as const) : ("logout_pending" as const),
      message: unavailable ? "" : logoutFailure,
    };
  }

  let channel: BroadcastChannel | undefined;
  let cloudChange: "signing_out" | "signed_out" | "changed" | undefined;
  let cloud: BroadcastChannel | undefined;

  function start(recheck: () => void, optOutKey: string) {
    cloud = new BroadcastChannel("od-auth-session");
    cloud.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      const type = isPlainObject(data) ? data.type : data;
      if (type !== "signed_out" && type !== "changed" && type !== "signing_out") return;
      cloudChange = type;
      try {
        if (type !== "changed") storage.set(optOutKey, "1");
      } catch {
        // fail-open: storage restrictions must not prevent a session check.
      }
      recheck();
    });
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
      if (reason !== "login" && reason !== "logout" && reason !== "switch") return;
      try {
        if (reason === "logout") storage.set(optOutKey, "1");
        else storage.remove(optOutKey);
      } catch {
        // fail-open: storage restrictions must not prevent a session check.
      }
      recheck();
    });
  }

  function announce(reason: Reason) {
    const notify = cloud?.postMessage.bind(cloud);
    notify?.(reason === "logout" ? { type: "signed_out", confirmedAtMs: Date.now() } : "changed");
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
      if (errors.length !== 1 || errors[0] !== "no_session") return "retry";
      if (app === studioMotion.studio && !motionGuestPage(url)) {
        if (!returned) return "retry";
        markLogin();
        const params = new URLSearchParams({
          returnTo: returnTo(url.pathname + url.search + url.hash),
        });
        location.assign(auth + "/login?" + params);
        return "redirect";
      }
    }
    const stamp = app === studioMotion.studio ? sessionStamp(storage) : undefined;
    return silentStudioSignIn(app, signal).then((result) => ({
      loginRequired: result === "login_required",
      stamp,
      signal,
    }));
  }

  async function finish(
    {
      loginRequired,
      stamp,
      signal,
    }: { loginRequired: boolean; stamp: string | undefined; signal: AbortSignal },
    summary: SessionSummary,
    optedOut: () => boolean,
    readSummary: ReadSummary,
  ) {
    if (app === studioGame.studio || summary.account.state !== "signed-out") return summary;
    const action =
      summary.pair === "motion_signed_out" && loginRequired
        ? await recover(stamp, summary.generation, signal, optedOut)
        : handoff();
    if (action === "redirect") return action;
    if (action === "manual") return summary;
    if (action === "recheck" && !signal.aborted) {
      let login: LoginChange | undefined;
      const next = await readSummary(true, signal, (change) => {
        login = change;
      });
      if (stamp && stamp === sessionStamp(storage, login) && !optedOut()) return next;
    }
    return accountState("unavailable");
  }

  async function recover(
    stamp: string | undefined,
    generation: string | undefined,
    signal: AbortSignal,
    optedOut: () => boolean,
  ) {
    function current() {
      return (
        !signal.aborted &&
        window.parent === window &&
        navigator.onLine &&
        !optedOut() &&
        !!stamp &&
        stamp === sessionStamp(storage) &&
        browserStorage("local").getItem(optOut) !== "1"
      );
    }
    try {
      if (!generation || !current()) return "manual";
      const revision = JSON.stringify([generation, browserStorage("local").getItem(changeKey)]);
      if (storage.get(attempted, "session") === revision) return "manual";
      const base = studioGame.services.auth;
      const response = await requestService(base + "/me", { signal });
      const game = await readResponse(response);
      if (!current()) return "manual";
      if (
        response?.status === 401 ||
        (response?.status === 200 && isPlainObject(game) && game.authenticated === false)
      )
        return handoff();
      if (
        response?.status !== 200 ||
        !isPlainObject(game) ||
        game.authenticated !== true ||
        game.authMode !== "oidc" ||
        game.authMethod !== "session_cookie" ||
        !isPlainObject(game.user) ||
        typeof game.user.id !== "string" ||
        !game.user.id.trim() ||
        storage.get(attempted, "session") === revision
      )
        return "manual";
      storage.set(attempted, revision, "session");
      const retry = await syncAmrSession(base + "/amr-session", signal);
      if (!current() || !retry) return "manual";
      await silentStudioSignIn(app, signal, 10_000);
      return current() ? "recheck" : "retry";
    } catch {
      return "manual";
    }
  }

  function handoff() {
    if (app === studioMotion.studio && motionGuestPage(location)) return "manual";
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
    finish,
    isMotionGuest({ account, pair }: SessionSummary) {
      return (
        app === studioMotion.studio &&
        account.state === "signed-out" &&
        pair === "motion_signed_out"
      );
    },
    beginLogout(owner: string | undefined, retry: boolean, key: string) {
      retryLogout = retry;
      operation = new AbortController();
      try {
        storage.set(key, "1");
        if (!retry) clearLogoutTarget(storage, app === studioMotion.studio);
        const notify = cloud?.postMessage.bind(cloud);
        notify?.({ type: "signing_out" });
      } catch {
        // fail-open: the in-page lock still stops automatic login.
      }
      if (app === studioGame.studio && !logoutOwner && owner) setLogoutOwner(owner);
    },
    logout: async (owner?: string) => {
      const response = operation
        ? await logoutStudio(
            logoutOwner ?? owner,
            storage,
            app === studioMotion.studio,
            retryLogout,
            operation.signal,
          )
        : null;
      if (response?.status === 409 && logoutOwner) {
        setLogoutOwner(null);
        operation?.abort();
      }
      return response;
    },
    logoutPending: () => Boolean(operation || logoutOwner || motionPending?.()),
    endLogout() {
      const interrupted = operation?.signal.aborted;
      operation = undefined;
      return interrupted;
    },
    interruptLogout: () => operation?.abort(),
    logoutInterrupted: () => operation?.signal.aborted,
    confirmLogout() {
      if (logoutOwner) setLogoutOwner(null);
      if (app === studioMotion.studio) clearLogoutTarget(storage, true);
    },
    reviewLogout,
    returnTo,
    markLogin,
    completed,
    cancel: () => storage.remove(loginKey, "session"),
    dispose() {
      channel?.close();
      cloud?.close();
      operation?.abort();
    },
  };
}

function readOwner(storage: ShellStorage) {
  try {
    return storage.get(logoutOwnerKey, "session");
  } catch {
    // fail-open: storage restrictions must not prevent session verification.
    return null;
  }
}
