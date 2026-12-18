import {
  isInAppPath,
  type AuthFailure,
  type AuthFailureOutcome,
  type SessionAccount,
  type SignInRequest,
} from "@opendesignai/contracts";
import { flushSync } from "react-dom";
import { desktopLogin } from "../desktop/login.ts";
import { accountState, sessionApi } from "./api.ts";
import { shellApi, motionMount } from "../../../../registry/shell-mount.ts";
import { createMountedSession, motionReturn, type ProjectAccess } from "./mounted-session.ts";
import { oneTapAttribution } from "./attribution.ts";
import { disableGoogleAutoSelect } from "./google.ts";
import { hadSessionKey, pendingIntents } from "./intents.ts";
import { oneTap, openOneTapPricing } from "./one-tap.ts";
import { silentSignIn } from "./silent.ts";
import { independentGame, gameReturn, notifyGameChange } from "./ogsd.ts";
import { sessionStamp } from "./startup-session.ts";
import { createMountedRecheck } from "./mounted-recheck.ts";
import { createPreviewHandoff } from "./verified-preview.ts";
import { intentGeneration, sessionSync, type SessionChange } from "./sync.ts";
import type { ReadSummary, SessionOptions, SessionSummary, SessionView } from "./session-types.ts";
import { trackSignIn, trackSignOut } from "./account-events.ts";
import { logoutOwner } from "./studio-logout.ts";
import { studioSession } from "./studio-session.ts";

const optOutKey = "auth.silent-opt-out";
const suppressOnceKey = "auth.one-tap-suppress-once";
const loginPendingKey = "auth.login-pending";

function optional<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    // fail-open: best-effort storage work must not interrupt account transitions.
    return undefined;
  }
}

export const sessionUnavailableMessage =
  "Temporarily unable to verify your login status. Your session and drafts are preserved — please retry shortly.";

export function createSession(options: SessionOptions) {
  const { storage, tracking } = options;
  const mounted = options.mount && createMountedSession(options.mount, storage, options.product);
  const studio = options.studio && studioSession(options.studio, storage, mounted?.logoutPending);
  const recheck = mounted && createMountedRecheck(revalidatePeer);
  let switchTimer: ReturnType<typeof setTimeout> | undefined;
  let stopMounted: (() => void) | undefined;
  let previousProject: string | undefined;
  let alignment: AbortController | undefined;
  const api = sessionApi(
    options.product,
    options.auth,
    undefined,
    options.ogsdGame && !independentGame(options.studioLegacyTest)
      ? motionMount.shellAssetPrefix
      : shellApi(options.mount),
  );
  let billingHandoff = api.upgrade;
  const intents = pendingIntents(storage, Boolean(studio));
  let workspaceChange: { invalidated: boolean } | undefined;
  const attribution = oneTapAttribution(storage);
  const listeners = new Set<() => void>();
  let view: SessionView = {
    ...accountState("unavailable"),
    loading: api.configured,
    busy: false,
    message: "",
    hasDraft: false,
  };
  const preview =
    mounted &&
    options.history &&
    createPreviewHandoff(
      options.history,
      () => mounted.project(options.href()),
      () => sessionStamp(storage),
      () =>
        view.pair === "matched" && !view.busy && !view.loading && !mounted.needsInvalidation()
          ? view.account
          : undefined,
    );
  let attemptedInitial = false;
  let suppressOneTap = false;
  let hadSession = false;
  let optedOutInPage = false;
  let abortedReads = 0;
  let read:
    | {
        controller: AbortController;
        promise: Promise<SessionAccount>;
        forced: boolean;
        initialSilent?: { generation: string | undefined };
        recovery?: Promise<AuthFailureOutcome>;
      }
    | undefined;
  let recoveryReturnTo: string | undefined;

  function update(patch: Partial<SessionView>) {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  }

  function clearSignOutState(generation?: string) {
    optional(() => intents.signOut(generation));
    hadSession = false;
    recoveryReturnTo = undefined;
    optional(() => storage.remove(hadSessionKey, "session"));
    optional(() => storage.remove(loginPendingKey, "session"));
  }

  const readSummary: ReadSummary = async (force, signal, confirmed) => {
    const generation = intentGeneration(storage)?.id;
    const pair = mounted && (await mounted.verify(signal, view.pair === "matched", confirmed));
    if (pair && pair !== "matched") {
      const state = ["game_signed_out", "motion_signed_out", "continue", "retry"].includes(pair)
        ? "signed-out"
        : "unavailable";
      return { ...accountState(state), generation, pair };
    }
    if (signal.aborted) return accountState("unavailable");
    if (!mounted) return { ...(await api.summary(force, signal)), generation };
    const stale = () => mounted.needsInvalidation() || generation !== intentGeneration(storage)?.id;
    const unavailable = { ...accountState("unavailable"), pair: "unavailable" as const };
    if (stale()) return unavailable;
    const project = mounted.project(options.href());
    const offer =
      project && (view.loading || view.pair !== "matched") ? preview?.begin() : undefined;
    const [summary, initialAccess] = await Promise.all([
      api.summary(force, signal),
      mounted.verifyProject(project, signal),
    ]);
    if (signal.aborted || stale()) return unavailable;
    if (initialAccess === "game_signed_out" || initialAccess === "motion_signed_out")
      return { ...accountState("signed-out"), generation, pair: initialAccess };
    if (initialAccess === "account_mismatch" || initialAccess === "workspace_mismatch")
      return { ...unavailable, pair: initialAccess };
    if (summary.account.state !== "signed-in")
      return { ...summary, generation, pair: summary.mismatch ?? "unavailable" };
    const current = mounted.project(options.href());
    let access: ProjectAccess = initialAccess;
    if (project !== current) {
      if (view.loading || view.pair !== "matched" || initialAccess === "unavailable")
        return { ...unavailable, checked: summary.account };
      access = await mounted.verifyProject(current, signal);
      if (signal.aborted || stale() || current !== mounted.project(options.href()))
        return { ...unavailable, checked: summary.account };
    }
    if (access === "game_signed_out" || access === "motion_signed_out")
      return { ...accountState("signed-out"), generation, pair: access };
    if (typeof access !== "string") {
      offer?.(access, summary.account);
      access = "matched";
    }
    if (access !== "matched" && access !== "project_unavailable")
      return { ...unavailable, pair: access, checked: summary.account };
    if (access === "project_unavailable" && current && current === previousProject)
      return { ...summary, generation, pair: "previous_account_project" };
    return { ...summary, generation, pair: access };
  };

  function publish(summary: SessionSummary, change?: SessionChange, fromPeer = false) {
    if (summary.pair !== "previous_account_project") previousProject = undefined;
    const { account: previous, billing: priorBill } = view;
    const { account: raw, billing, workspaces, appUserId, upgradeHandoff, dev } = summary;
    const account = studio?.isMotionGuest(summary) ? { ...raw, guestMode: true } : raw;
    if (dev !== undefined || upgradeHandoff !== undefined)
      billingHandoff = dev || upgradeHandoff === false ? undefined : api.upgrade;
    if (
      mounted &&
      !studio &&
      (summary.pair === "game_signed_out" ||
        summary.pair === "account_mismatch" ||
        summary.pair === "workspace_mismatch")
    ) {
      optional(intents.clear);
    }
    optional(() => intents.setAccount(account, summary.generation));
    if (account.state === "signed-in") {
      hadSession = true;
      optedOutInPage = false;
      optional(() => storage.set(hadSessionKey, "1", "session"));
      if ((!mounted || studio) && storageFlag(optOutKey)) optional(() => storage.remove(optOutKey));
      recoveryReturnTo = undefined;
      tracking.setIdentity(appUserId ?? account.user?.id ?? null, fromPeer ? "peer" : "local");
    } else if (account.state === "signed-out" || account.state === "reauth-required") {
      const expired =
        account.state === "reauth-required" && previous.state !== "reauth-required" && hadSession;
      if (expired && !fromPeer) tracking.expireIdentity();
      else tracking.setIdentity(null, fromPeer ? "peer" : change === "logout" ? "reset" : "local");
    }
    update({
      pair: summary.pair,
      account,
      billing,
      billingInterval: summary.billingInterval,
      workspaces,
      appUserId,
      upgradeHandoff,
      dev,
      loading: false,
      hasDraft: account.state === "reauth-required" && (optional(intents.hasDraft) ?? false),
      ...(account.state === "signed-in" || change === "logout" ? { message: "" } : {}),
    });
    if (JSON.stringify(previous) !== JSON.stringify(account) || change)
      options.accountChanged(account);
    if (JSON.stringify(priorBill) !== JSON.stringify(billing)) options.billingChanged?.(billing);
  }

  function storageFlag(key: string, area: "local" | "session" = "local") {
    return optional(() => storage.get(key, area)) === "1";
  }

  function optedOut() {
    return optedOutInPage || storageFlag(optOutKey);
  }

  function cancelRead() {
    preview?.clear();
    const previous = read;
    read = undefined;
    if (previous) {
      abortedReads++;
      previous.controller.abort();
    }
  }

  function trySilent(signal: AbortSignal) {
    if (nativeLogin || options.ogsdGame || optedOut() || view.dev) return;
    if (typeof document === "undefined" || window.parent !== window) return;
    const url = api.silentLoginUrl();
    if (url) return silentSignIn(url, signal);
  }

  const google = oneTap({
    api,
    attribution,
    track: (event) => options.track(event),
    async signedIn() {
      const account = await load(true, "login");
      return account.state === "signed-in" && !view.busy;
    },
    pricing(appUserId) {
      if (view.account.state !== "signed-in" || optedOut() || view.busy) return;
      openOneTapPricing(options, view, api.upgrade, appUserId);
    },
    failed: () => update({ message: "One Tap sign-in failed. Please try again." }),
  });

  function load(
    refresh: boolean | "revalidate" = false,
    change?: SessionChange,
    fromPeer = false,
  ): Promise<SessionAccount> {
    if (
      workspaceChange?.invalidated ||
      (studio?.logoutPending() && (view.busy || (!refresh && !read && !view.loading)))
    )
      return Promise.resolve(accountState("unavailable").account);
    const held = holdSwitch();
    if (held) return Promise.resolve(held);
    if (view.pair === "matched" && mounted?.needsLock()) {
      invalidateOnResume();
      return read?.promise ?? Promise.resolve(accountState("unavailable").account);
    }
    const force =
      !!studio?.logoutPending() ||
      refresh === true ||
      (refresh === "revalidate" && (fromPeer || !!recheck?.pending()));
    if (!change && read) {
      if (!force || read.forced) return read.promise;
      return read.promise.then(() => load(true));
    }
    if (!change && !refresh && !view.loading && view.account.state !== "unavailable")
      return Promise.resolve(view.account);
    cancelRead();
    const controller = new AbortController();
    const { signal } = controller;
    if (studio?.logoutPending() && !view.loading) update({ loading: true });
    const initial = !attemptedInitial && change === undefined && !fromPeer;
    attemptedInitial = true;
    const promise = (async () => {
      let next = await readSummary(force, signal);
      if (signal.aborted) return view.account;
      const pending = studio?.logoutPending() && (await studio.reviewLogout(next, signal));
      if (signal.aborted) return view.account;
      if (pending) {
        update(pending);
        return accountState("unavailable").account;
      }
      const blocked = holdSwitch();
      if (blocked) return blocked;
      if (!mounted && refresh === "revalidate" && next.account.state === "unavailable")
        return view.account;
      if (view.pair === "matched" && mounted?.needsInvalidation()) {
        invalidateOnResume();
        return accountState("unavailable").account;
      }
      if (recheck?.retain(view, next, refresh === "revalidate")) return next.account;
      let localChange = change;
      if (
        (studio
          ? initial ||
            (!fromPeer && refresh !== "revalidate" && view.account.state === "unavailable")
          : !mounted && initial) &&
        next.account.state === "signed-out" &&
        read?.controller === controller
      ) {
        const generation = intentGeneration(storage)?.id;
        const silent = studio
          ? !optedOut() && !suppressOneTap && (optional(() => studio.begin(signal)) ?? "retry")
          : trySilent(signal);
        if (silent === "redirect") return view.account;
        if (silent === "retry") next = accountState("unavailable");
        else if (silent) {
          read.initialSilent = { generation };
          read.forced = true;
          const result = await silent;
          if (signal.aborted) return view.account;
          next = await readSummary(true, signal);
          if (signal.aborted) return view.account;
          if (next.generation !== intentGeneration(storage)?.id) {
            next = await readSummary(true, signal);
            if (signal.aborted) return view.account;
            if (next.generation !== intentGeneration(storage)?.id)
              next = accountState("unavailable");
          }
          if (studio && typeof result === "object" && !optedOut()) {
            const recovered = await studio.finish(result, next, optedOut, readSummary);
            if (signal.aborted || recovered === "redirect") return view.account;
            next = recovered;
          }
          delete read.initialSilent;
          if (read.recovery) return publishRecovery(next);
          if (next.account.state === "signed-in") localChange = "login";
        }
      }
      if (signal.aborted) return view.account;
      const completed =
        studio &&
        !fromPeer &&
        next.account.state === "signed-in" &&
        (view.account.user && view.account.user.id !== next.account.user?.id
          ? "switch"
          : optional(studio.completed));
      if (next.account.state === "signed-in") {
        if (completed) localChange = "login";
        if (localChange !== "login" || fromPeer) google.cancel();
        if (initial && storageFlag(loginPendingKey, "session")) localChange = "login";
        optional(() => storage.remove(loginPendingKey, "session"));
      } else if (
        (!mounted || studio) &&
        next.account.state === "signed-out" &&
        !localChange &&
        (view.account.state === "reauth-required" ||
          ((studio || initial || refresh === "revalidate") && hadSession))
      ) {
        next = { ...accountState("reauth-required", next.account.guestMode), pair: next.pair };
      }
      const confirmedChange =
        next.account.state === "signed-in" || next.account.state === "signed-out"
          ? localChange
          : undefined;
      publish(next, confirmedChange, fromPeer);
      if (refresh === "revalidate" && next.account.state === "signed-in") options.onRevalidated?.();
      if (!fromPeer && confirmedChange === "login" && next.account.state === "signed-in")
        announce(confirmedChange, completed === "switch");
      if (
        initial &&
        !options.ogsdGame &&
        !options.mount &&
        !nativeLogin &&
        next.account.state === "signed-out" &&
        !view.busy
      )
        google.start(suppressOneTap || optedOut());
      return view.account;
    })().finally(() => {
      if (read?.controller === controller) read = undefined;
    });
    read = { controller, promise, forced: force };
    return promise;
  }

  const sync = sessionSync(
    storage,
    (type, generation) => {
      google.cancel();
      if (type === "logout") {
        clearSignOutState(generation);
        disableGoogleAutoSelect();
        optedOutInPage = true;
        tracking.setIdentity(null, "peer");
      }
      if (studio?.logoutPending()) return invalidateOnResume();
      if (mounted) return type === "logout" ? invalidate() : revalidatePeer();
      void load(true, type, true);
    },
    () => optional(intents.reconcile),
    () => {
      if (!mounted && options.onVisible) options.onVisible();
      else revalidate();
    },
  );

  function announce(change: SessionChange, switching = false) {
    if (studio && change !== "workspace")
      optional(() => studio.announce(switching ? "switch" : change));
    if (options.ogsdGame) optional(() => notifyGameChange(change));
    sync.publish(change);
  }

  const lock = () => update({ loading: true, pair: undefined, message: "" });

  function holdSwitch() {
    if (!mounted) return;
    clearTimeout(switchTimer);
    const delay = mounted.hostSwitchDelay();
    if (!delay) return;
    switchTimer = setTimeout(invalidateOnResume, delay);
    cancelRead();
    if (!view.loading || view.pair || view.account.state !== "unavailable")
      update({ ...accountState("unavailable"), loading: true, pair: undefined, message: "" });
    return view.account;
  }

  function invalidate(immediate = false) {
    cancelRead();
    recheck?.reset();
    if (studio?.logoutPending()) {
      if (view.busy) studio.interruptLogout();
      else {
        lock();
        void load(true, undefined, true);
      }
      return;
    }
    if (view.busy && !alignment) {
      if (!workspaceChange) return;
      workspaceChange.invalidated = true;
    }
    alignment?.abort();
    if (immediate) flushSync(lock);
    else lock();
    if (view.busy) return;
    void load(true, undefined, true);
  }

  async function align(workspace: boolean) {
    if (!mounted || view.busy || view.loading) return;
    if (mounted.needsInvalidation()) return invalidateOnResume();
    cancelRead();
    const project = mounted.project(options.href());
    alignment = new AbortController();
    const { signal } = alignment;
    update({ busy: true, loading: true, message: "" });
    try {
      const ok = await mounted.align(workspace, signal);
      if (ok && !workspace && !signal.aborted) previousProject = project;
      if (!signal.aborted && !ok)
        update({
          message: workspace
            ? "Could not switch workspaces. Please try again."
            : "Could not sign out. Please try again.",
        });
    } finally {
      alignment = undefined;
      update({ busy: false });
      await load(true);
    }
  }

  const invalidateOnResume = () => invalidate(true);

  function revalidatePeer(join = false) {
    if (mounted?.needsLock() || view.pair !== "matched" || view.loading || view.busy)
      return invalidateOnResume();
    if (join && read?.forced && !mounted?.needsInvalidation()) return;
    cancelRead();
    void load("revalidate", undefined, true);
  }

  function revalidate() {
    if (mounted?.needsInvalidation()) return revalidatePeer();
    if (!read && !view.busy) void load("revalidate");
  }

  function publishRecovery(next: SessionSummary) {
    if (next.account.state === "signed-in") {
      publish(next, "login");
      announce("login");
    } else {
      publish(accountState("reauth-required", next.account.guestMode ?? view.account.guestMode));
    }
    return view.account;
  }

  function reportAuthFailure(failure: AuthFailure): Promise<AuthFailureOutcome> {
    if (studio?.logoutPending()) return Promise.resolve({ handled: false });
    const { status, code } = failure;
    const mismatch =
      status === 403 && (code === "account_mismatch" || code === "workspace_mismatch");
    if ((mounted && [401, 403, 503].includes(status)) || (options.ogsdGame && mismatch)) {
      const expired = view.account.state === "signed-in";
      if (status === 403 && !mismatch) {
        revalidate();
        return Promise.resolve({ handled: false });
      }
      const guest = status === 401 && code === view.pair && studio?.isMotionGuest(view);
      if (!guest && (status !== 503 || !recheck?.pause())) invalidate();
      return Promise.resolve(
        status === 503
          ? { handled: true, kind: "auth_unavailable" }
          : { handled: true, kind: "auth_required", sessionExpired: expired },
      );
    }
    if (status === 503 && code?.toLowerCase() === "auth_unavailable") {
      update({ message: "Sign-in is temporarily unavailable." });
      return Promise.resolve({ handled: true, kind: "auth_unavailable" });
    }
    if (status !== 401 || !api.configured) return Promise.resolve({ handled: false });
    if (!hadSession && code?.toLowerCase() === "session_expired") {
      hadSession = true;
      optional(() => storage.set(hadSessionKey, "1", "session"));
    }
    if (read?.recovery) return read.recovery;
    if (failure.returnTo !== undefined) recoveryReturnTo = failure.returnTo;
    const sessionExpired = hadSession || view.account.state === "signed-in";
    const outcome = { handled: true, kind: "auth_required", sessionExpired } as const;
    if (view.account.state === "reauth-required" || view.busy) return Promise.resolve(outcome);
    google.cancel();
    if (read?.initialSilent && read.initialSilent.generation === intentGeneration(storage)?.id) {
      read.recovery = read.promise.then(() => outcome);
      return read.recovery;
    }
    cancelRead();
    attemptedInitial = true;
    const controller = new AbortController();
    const { signal } = controller;
    const promise = (async () => {
      await trySilent(signal);
      if (signal.aborted) return view.account;
      const next = await readSummary(true, signal);
      if (signal.aborted) return view.account;
      return publishRecovery(next);
    })().finally(() => {
      if (read?.controller === controller) read = undefined;
    });
    const recovery = promise.then(() => outcome);
    read = { controller, promise, forced: true, recovery };
    return recovery;
  }

  let nativeLoginGeneration = 0;
  const nativeLogin = desktopLogin(options.desktop, {
    pending() {
      nativeLoginGeneration++;
      cancelRead();
      google.cancel();
      update({ busy: true, message: "" });
    },
    async authenticated() {
      const generation = ++nativeLoginGeneration;
      update({ busy: true, message: "" });
      try {
        const account = await load(true, "login");
        if (generation === nativeLoginGeneration && account.state !== "signed-in")
          update({ message: "Sign-in is temporarily unavailable." });
      } finally {
        if (generation === nativeLoginGeneration) update({ busy: false });
      }
    },
    canceled(failed) {
      nativeLoginGeneration++;
      optional(() => storage.remove(loginPendingKey, "session"));
      optional(intents.cancel);
      update({ busy: false, message: failed ? "Sign-in is temporarily unavailable." : "" });
      if (view.loading) void load(true);
    },
  });

  function start() {
    const url = new URL(location.href);
    const cancelled = url.searchParams.get("auth_cancelled") === "1";
    hadSession = storageFlag(hadSessionKey, "session");
    suppressOneTap =
      storageFlag(suppressOnceKey, "session") || url.searchParams.get("od_onetap_suppress") === "1";
    if (suppressOneTap) optional(() => storage.remove(suppressOnceKey, "session"));
    if (cancelled) {
      optional(() => storage.remove(loginPendingKey, "session"));
      if (mounted) optional(mounted.cancelLogin);
      if (studio) optional(studio.cancel);
      optional(intents.cancel);
      suppressOneTap = true;
    }
    if (cancelled || url.searchParams.get("od_onetap_suppress") === "1") {
      url.searchParams.delete("od_onetap_suppress");
      url.searchParams.delete("auth_cancelled");
      window.history.replaceState(window.history.state, "", url);
    }
    attribution.capture();
    stopMounted = mounted?.listen(invalidateOnResume, revalidate);
    sync.start();
    if (studio) optional(() => studio.start(invalidateOnResume, optOutKey));
    void nativeLogin?.start();
    void load();
  }

  function requestSignIn(request: SignInRequest = {}) {
    if (!api.canSignIn || view.busy || studio?.logoutPending()) return false;
    if (mounted && !mounted.canLogin(view.pair)) return false;
    const destination =
      request.returnTo ?? request.intent?.returnTo ?? recoveryReturnTo ?? options.href();
    const params = new URLSearchParams({
      returnTo: studio
        ? studio.returnTo(destination)
        : options.mount
          ? motionReturn(destination, options.mount)
          : options.ogsdGame
            ? gameReturn(destination, options.studioLegacyTest)
            : isInAppPath(destination)
              ? destination
              : "/",
      hook_id: request.hookId || "header_signin",
    });
    if (studio)
      optional(() =>
        studio.markLogin(view.account.state === "signed-in" || view.pair === "choose_account"),
      );
    if (mounted && (view.pair === "game_signed_out" || view.pair === "choose_account")) {
      mounted.login(view.pair === "game_signed_out", destination, view.pair === "choose_account");
      return true;
    }
    if (request.entryId) params.set("entry_id", request.entryId);
    if (tracking.allowed()) params.set("device_id", tracking.getDeviceId());
    const url = api.loginUrl(params);
    if (!url) return false;
    const { intent } = request;
    if (intent) optional(() => intents.save(intent));
    optional(() => storage.set(loginPendingKey, "1", "session"));
    cancelRead();
    google.cancel();
    trackSignIn(options);
    if (nativeLogin) void nativeLogin.signIn(params.get("returnTo") ?? "/");
    else {
      mounted?.markLogin(false);
      location.assign(url);
    }
    return true;
  }

  async function signOut() {
    if (
      !api.canSignIn ||
      view.busy ||
      (studio && view.loading) ||
      (studio?.logoutPending() && view.pair !== "logout_pending")
    )
      return;
    recheck?.reset();
    const owner = studio && logoutOwner(view);
    if (studio && !owner && view.pair !== "logout_pending") return;
    const ticket = mounted?.beginLogout(view.pair === "logout_pending", owner);
    if (mounted && !ticket) return invalidate();
    studio?.beginLogout(owner);
    update({
      busy: true,
      message: "",
      ...((mounted || studio) && { pair: "logout_pending" as const }),
    });
    cancelRead();
    google.cancel();
    try {
      if (!mounted) await trackSignOut(options);
      const response = await (studio ? studio.logout() : api.logout());
      if (studio?.logoutInterrupted()) return;
      const outcome =
        mounted && ticket
          ? await mounted.finishLogout(ticket, response)
          : response?.ok
            ? "confirmed"
            : "failed";
      if (outcome === "recheck") {
        update({ busy: false });
        return invalidate();
      }
      if (outcome === "failed") {
        update({ message: "Could not sign out. Please try again." });
        return;
      }
      studio?.confirmLogout();
      cancelRead();
      clearSignOutState();
      optedOutInPage = true;
      optional(() => storage.set(optOutKey, "1"));
      optional(() => storage.set(suppressOnceKey, "1", "session"));
      disableGoogleAutoSelect();
      publish(
        {
          ...accountState("signed-out", view.account.guestMode),
          ...(mounted && {
            pair: studio ? ("motion_signed_out" as const) : ("game_signed_out" as const),
          }),
        },
        "logout",
      );
      announce("logout");
    } finally {
      const recheckLogout = studio?.endLogout();
      update({ busy: false, ...(recheckLogout && { loading: true }) });
      if (recheckLogout) await load(true, undefined, true);
    }
  }

  async function switchWorkspace(id: string) {
    if (mounted || studio?.logoutPending()) return;
    if (
      view.busy ||
      view.account.state !== "signed-in" ||
      id === view.account.workspace?.id ||
      !view.workspaces.some((workspace) => workspace.id === id)
    )
      return;
    if (studio) workspaceChange = { invalidated: false };
    update({ busy: true, message: "" });
    cancelRead();
    try {
      const response = await api.switchWorkspace(id);
      if (workspaceChange?.invalidated) return;
      if (response?.status === 401) {
        update({ busy: false });
        await reportAuthFailure({ status: 401 });
        return;
      }
      if (!response?.ok) {
        update({ message: "Could not switch workspaces. Please try again." });
        return;
      }
      announce("workspace");
      await load(true, "workspace");
    } finally {
      const invalidated = workspaceChange?.invalidated;
      workspaceChange = undefined;
      update({ busy: false });
      if (invalidated) await load(true, undefined, true);
    }
  }

  return {
    recheckPendingLogout() {
      if (!studio?.logoutPending()) return false;
      invalidateOnResume();
      return true;
    },
    studioLegacyTest: options.studioLegacyTest,
    bindPreview: preview?.bind,
    bindRecheck: recheck?.bind,
    configured: api.configured,
    canSignIn: api.canSignIn,
    billingHandoff: () => (options.ogsdGame ? undefined : billingHandoff),
    intents,
    start,
    dispose() {
      clearTimeout(switchTimer);
      stopMounted?.();
      preview?.dispose();
      recheck?.dispose();
      studio?.dispose();
      if (mounted || studio) {
        cancelRead();
        alignment?.abort();
      }
      nativeLoginGeneration++;
      nativeLogin?.dispose();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => view,
    abortedReads: () => abortedReads,
    getAccount: (refresh?: boolean) => load(refresh),
    revalidate,
    reportAuthFailure,
    requestSignIn,
    align,
    async switchHost() {
      if (!mounted || view.busy) return;
      await signOut();
      if (view.pair === "game_signed_out" || (studio && view.pair === "motion_signed_out")) {
        if (studio) optional(() => studio.markLogin(true));
        mounted.login(!studio, options.href(), true);
      }
    },
    signOut,
    switchWorkspace,
  };
}
