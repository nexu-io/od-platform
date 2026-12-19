import type {
  AuthFailure,
  AuthFailureOutcome,
  SessionAccount,
  SignInRequest,
} from "@opendesignai/contracts";
import { flushSync } from "react-dom";
import { openDesktopPricing } from "../desktop/host.ts";
import { desktopLogin } from "../desktop/login.ts";
import { accountState, sessionApi, type AccountSummary } from "./api.ts";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { createMountedSession, type PairState, type ProjectAccess } from "./mounted-session.ts";
import { oneTapAttribution } from "./attribution.ts";
import { disableGoogleAutoSelect } from "./google.ts";
import { hadSessionKey, pendingIntents } from "./intents.ts";
import { oneTap } from "./one-tap.ts";
import { campaignPricingHref, openPricing } from "./pricing.ts";
import { createGamePopup } from "./game-popup.ts";
import { signInClick, signInReturn, signInParams, silentSync } from "./sign-in.ts";
import { independentGame, notifyGameChange, gameLoginSuppressed, gameSwitchDelay } from "./ogsd.ts";
import { sessionStamp } from "./startup-session.ts";
import { createMountedRecheck } from "./mounted-recheck.ts";
import { createPreviewHandoff } from "./verified-preview.ts";
import type { SessionOptions } from "./session-options.ts";
import { intentGeneration, sessionSync, type SessionChange } from "./sync.ts";

const optOutKey = "auth.silent-opt-out";
const suppressOnceKey = "auth.one-tap-suppress-once";
const loginPendingKey = "auth.login-pending";
type SessionSummary = AccountSummary & {
  checked?: SessionAccount;
  pair?: PairState | undefined;
  generation?: string | undefined;
};

type SessionView = AccountSummary & {
  guestLogin?: boolean;
  pair?: PairState | undefined;
  loading: boolean;
  busy: boolean;
  message: string;
  hasDraft: boolean;
};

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
  const mounted =
    options.mount && createMountedSession(options.mount, storage, options.product, options.auth);
  const recheck = mounted && createMountedRecheck(revalidatePeer);
  let switchTimer: ReturnType<typeof setTimeout> | undefined;
  let stopMounted: (() => void) | undefined;
  let previousProject: string | undefined;
  let alignment: AbortController | undefined;
  const api = sessionApi(
    options.product,
    options.auth,
    undefined,
    options.ogsdGame && !independentGame()
      ? motionMount.shellAssetPrefix
      : options.mount?.shellAssetPrefix,
  );
  let billingHandoff = api.upgrade;
  const intents = pendingIntents(storage);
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
  let deferredOneTap = false;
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

  async function readSummary(force: boolean, signal: AbortSignal): Promise<SessionSummary> {
    const generation = intentGeneration(storage)?.id;
    const pair = mounted ? await mounted.verify(signal, view.pair === "matched") : undefined;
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
  }

  function publish(summary: SessionSummary, change?: SessionChange, fromPeer = false) {
    if (summary.pair !== "previous_account_project") previousProject = undefined;
    const { account: previous, billing: previousBilling } = view;
    const { account: raw, billing, workspaces, appUserId, upgradeHandoff, dev } = summary;
    const account = summary.pair === "game_signed_out" ? { ...raw, guestMode: true } : raw;
    if (dev !== undefined || upgradeHandoff !== undefined)
      billingHandoff = dev || upgradeHandoff === false ? undefined : api.upgrade;
    if (
      mounted &&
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
      if (!mounted && storageFlag(optOutKey)) optional(() => storage.remove(optOutKey));
      recoveryReturnTo = undefined;
      tracking.setIdentity(appUserId ?? account.user?.id ?? null, fromPeer ? "peer" : "local");
    } else if (account.state === "signed-out" || account.state === "reauth-required") {
      const expired =
        account.state === "reauth-required" && previous.state !== "reauth-required" && hadSession;
      if (expired && !fromPeer) tracking.expireIdentity();
      else tracking.setIdentity(null, fromPeer ? "peer" : change === "logout" ? "reset" : "local");
    }
    update({
      guestLogin:
        options.ogsdGame === true &&
        !fromPeer &&
        change === "login" &&
        previous.state === "signed-out" &&
        account.state === "signed-in",
      pair: summary.pair,
      account,
      billing,
      billingInterval: summary.billingInterval,
      workspaces,
      appUserId,
      externalWorkspaceId: summary.externalWorkspaceId,
      upgradeHandoff,
      dev,
      loading: false,
      hasDraft: account.state === "reauth-required" && (optional(intents.hasDraft) ?? false),
      ...(account.state === "signed-in" || change === "logout" ? { message: "" } : {}),
    });
    if (JSON.stringify(previous) !== JSON.stringify(account) || change)
      options.accountChanged(account);
    if (JSON.stringify(previousBilling) !== JSON.stringify(billing))
      options.billingChanged?.(billing);
  }

  function storageFlag(key: string, area: "local" | "session" = "local") {
    return optional(() => storage.get(key, area)) === "1";
  }

  function optedOut() {
    return (
      optedOutInPage ||
      storageFlag(optOutKey) ||
      (options.ogsdGame === true && optional(gameLoginSuppressed) !== false)
    );
  }

  function cancelRead() {
    popup?.cancel();
    preview?.clear();
    const previous = read;
    read = undefined;
    if (previous) {
      abortedReads++;
      previous.controller.abort();
    }
  }

  function trySilent(signal: AbortSignal, initial = false) {
    if (nativeLogin || (options.ogsdGame && !initial) || optedOut() || view.dev) return;
    return silentSync(api, signal);
  }

  const google = oneTap({
    api,
    attribution,
    track: (event) => options.track(event),
    async signedIn(current) {
      const account = await load(true, "login", false, current);
      return account.state === "signed-in" && !view.busy;
    },
    pricing: options.ogsdGame ? undefined : oneTapPricing,
    failed: () => update({ message: "One Tap sign-in failed. Please try again." }),
  });

  function oneTapPricing(appUserId?: string) {
    if (view.account.state !== "signed-in" || optedOut() || view.busy) return;
    const expectedAppUserId = appUserId ?? view.appUserId;
    const at = new Date();
    const url = campaignPricingHref({
      desktop: Boolean(options.desktop),
      pricing: options.pricing,
      authHandoff: !view.dev && view.upgradeHandoff !== false ? api.upgrade : undefined,
      locale: options.locale,
      trackingProduct: options.trackingProduct(),
      source: "onetap",
      at,
      attribution: options.pricingAttribution?.(at),
      requireAuth: true,
      ...(expectedAppUserId && { expectedAppUserId }),
    });
    if (!url) return;
    if (options.desktop?.hasMethod("window", "openExternal")) {
      void openDesktopPricing(options.desktop, url);
    } else openPricing(url, Boolean(options.desktop));
  }

  function load(
    refresh: boolean | "revalidate" = false,
    change?: SessionChange,
    fromPeer = false,
    loginCurrent?: () => boolean,
  ): Promise<SessionAccount> {
    if (popup?.pending() && !change) return Promise.resolve(view.account);
    const held = holdSwitch();
    if (held) return Promise.resolve(held);
    if (view.pair === "matched" && mounted?.needsLock()) {
      invalidateOnResume();
      return read?.promise ?? Promise.resolve(accountState("unavailable").account);
    }
    const force =
      refresh === true || (refresh === "revalidate" && (fromPeer || !!recheck?.pending()));
    if (!change && read) {
      if (!force || read.forced) return read.promise;
      return read.promise.then(() => load(true));
    }
    if (!change && !refresh && !view.loading && view.account.state !== "unavailable")
      return Promise.resolve(view.account);
    cancelRead();
    const controller = new AbortController();
    const { signal } = controller;
    const initial = !attemptedInitial && change === undefined && !fromPeer;
    attemptedInitial = true;
    const candidate = initial || (deferredOneTap && !fromPeer && !change);
    const stamp = options.ogsdGame && candidate ? sessionStamp(storage) : undefined;
    const current =
      loginCurrent ??
      (() => {
        if (!stamp || stamp === sessionStamp(storage)) return true;
        google.cancel();
        invalidate();
        return false;
      });
    const offerLogin = candidate && (!options.ogsdGame || !!stamp);
    const promise = (async () => {
      let next = await readSummary(force, signal);
      if (signal.aborted || !current()) return view.account;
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
        !mounted &&
        initial &&
        offerLogin &&
        next.account.state === "signed-out" &&
        read?.controller === controller
      ) {
        const generation = intentGeneration(storage)?.id;
        const silent = trySilent(signal, true);
        if (silent) {
          read.initialSilent = { generation };
          read.forced = true;
          await silent;
          if (signal.aborted || !current()) return view.account;
          const refreshed = await readSummary(true, signal);
          if (signal.aborted || !current()) return view.account;
          if (options.ogsdGame && refreshed.account.state === "unavailable" && !refreshed.mismatch)
            deferredOneTap = true;
          else next = refreshed;
          if (next.generation !== intentGeneration(storage)?.id) {
            next = await readSummary(true, signal);
            if (signal.aborted) return view.account;
            if (next.generation !== intentGeneration(storage)?.id)
              next = accountState("unavailable");
          }
          delete read.initialSilent;
          if (read.recovery) return publishRecovery(next);
          if (next.account.state === "signed-in") localChange = "login";
        }
      }
      if (signal.aborted || !current()) return view.account;
      if (next.account.state === "signed-in") {
        if (localChange !== "login" || fromPeer) google.cancel();
        if (initial && storageFlag(loginPendingKey, "session")) localChange = "login";
        optional(() => storage.remove(loginPendingKey, "session"));
      } else if (
        !mounted &&
        next.account.state === "signed-out" &&
        !localChange &&
        (view.account.state === "reauth-required" ||
          ((initial || refresh === "revalidate") && hadSession))
      ) {
        next = accountState("reauth-required", next.account.guestMode);
      }
      const confirmedChange =
        next.account.state === "signed-in" || next.account.state === "signed-out"
          ? localChange
          : undefined;
      publish(next, confirmedChange, fromPeer);
      if (refresh === "revalidate" && next.account.state === "signed-in") options.onRevalidated?.();
      if (!fromPeer && confirmedChange === "login" && next.account.state === "signed-in")
        announce(confirmedChange);
      if (
        offerLogin &&
        !(initial && deferredOneTap) &&
        !options.mount &&
        !nativeLogin &&
        next.account.state === "signed-out" &&
        !view.busy
      )
        google.start(suppressOneTap || optedOut(), current);
      if (!initial && next.account.state !== "unavailable") deferredOneTap = false;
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
      if (mounted) return type === "logout" ? invalidate() : revalidatePeer();
      void load(true, type, true);
    },
    () => optional(intents.reconcile),
    () => {
      if (!mounted && options.onVisible) options.onVisible();
      else revalidate();
    },
  );

  function announce(change: SessionChange) {
    if (options.ogsdGame) optional(() => notifyGameChange(change));
    sync.publish(change);
  }

  const lock = () => update({ loading: true, pair: undefined, message: "" });

  function holdSwitch() {
    if (!mounted && !options.ogsdGame) return;
    clearTimeout(switchTimer);
    const delay = mounted ? mounted.hostSwitchDelay() : optional(gameSwitchDelay);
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
    if (view.busy && !alignment) return;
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
    if (failure.status === 401 && view.pair === "game_signed_out" && failure.code === view.pair)
      return Promise.resolve({ handled: true, kind: "auth_required", sessionExpired: false });
    const mismatch =
      failure.status === 403 &&
      (failure.code === "account_mismatch" || failure.code === "workspace_mismatch");
    if ((mounted && [401, 403, 503].includes(failure.status)) || (options.ogsdGame && mismatch)) {
      const expired = view.account.state === "signed-in";
      if (failure.status === 403 && !mismatch) {
        revalidate();
        return Promise.resolve({ handled: false });
      }
      if (failure.status !== 503 || !recheck?.pause()) invalidate();
      return Promise.resolve(
        failure.status === 503
          ? { handled: true, kind: "auth_unavailable" }
          : { handled: true, kind: "auth_required", sessionExpired: expired },
      );
    }
    if (failure.status === 503 && failure.code?.toLowerCase() === "auth_unavailable") {
      update({ message: "Sign-in is temporarily unavailable." });
      return Promise.resolve({ handled: true, kind: "auth_unavailable" });
    }
    if (failure.status !== 401 || !api.configured) return Promise.resolve({ handled: false });
    if (!hadSession && failure.code?.toLowerCase() === "session_expired") {
      hadSession = true;
      optional(() => storage.set(hadSessionKey, "1", "session"));
    }
    if (read?.recovery) return read.recovery;
    if (failure.returnTo !== undefined) recoveryReturnTo = failure.returnTo;
    const sessionExpired = hadSession || view.account.state === "signed-in";
    const outcome = { handled: true, kind: "auth_required", sessionExpired } as const;
    if (
      options.ogsdGame &&
      !sessionExpired &&
      (view.loading || view.account.state === "signed-out")
    )
      return read?.promise.then(() => outcome) ?? Promise.resolve(outcome);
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
    const { cancelled, suppress } = signInReturn();
    hadSession = storageFlag(hadSessionKey, "session");
    suppressOneTap = storageFlag(suppressOnceKey, "session") || suppress;
    if (suppressOneTap) optional(() => storage.remove(suppressOnceKey, "session"));
    if (cancelled) {
      optional(() => storage.remove(loginPendingKey, "session"));
      if (mounted) optional(mounted.cancelLogin);
      optional(intents.cancel);
    }
    attribution.capture();
    stopMounted = mounted?.listen(invalidateOnResume, revalidate);
    sync.start();
    void nativeLogin?.start();
    void load();
  }

  const popup =
    options.ogsdGame && !nativeLogin && !mounted
      ? createGamePopup({
          api,
          storage,
          eligible: () => !view.loading && !view.busy && view.account.state === "signed-out",
          prepare(request) {
            cancelRead();
            google.cancel();
            return signInParams(
              request,
              request.returnTo ?? request.intent?.returnTo ?? options.href(),
              options,
            );
          },
          commit(summary, generation, { intent }, signal) {
            publish({ ...summary, generation }, "login");
            if (!signal.aborted && intent) optional(() => intents.save(intent));
            announce("login");
          },
        })
      : undefined;

  function requestSignIn(request: SignInRequest = {}) {
    if (request.popup || !api.canSignIn || view.busy) return false;
    if (mounted && !mounted.canLogin(view.pair)) return false;
    const destination =
      request.returnTo ?? request.intent?.returnTo ?? recoveryReturnTo ?? options.href();
    if (mounted && (view.pair === "game_signed_out" || view.pair === "choose_account")) {
      mounted.login(view.pair === "game_signed_out", destination, view.pair === "choose_account");
      return true;
    }
    const params = signInParams(request, destination, options);
    const url = api.loginUrl(params);
    if (!url) return false;
    const { intent } = request;
    if (intent) optional(() => intents.save(intent));
    optional(() => storage.set(loginPendingKey, "1", "session"));
    cancelRead();
    google.cancel();
    void options.track(signInClick);
    if (nativeLogin) void nativeLogin.signIn(params.get("returnTo") ?? "/");
    else {
      mounted?.markLogin(false);
      location.assign(url);
    }
    return true;
  }

  async function signOut() {
    if (!api.canSignIn || view.busy) return;
    recheck?.reset();
    const ticket = mounted?.beginLogout(view.pair === "logout_pending");
    if (mounted && !ticket) return invalidate();
    update({ busy: true, message: "", ...(mounted && { pair: "logout_pending" as const }) });
    cancelRead();
    google.cancel();
    try {
      if (!mounted)
        await tracking.flushBeforeLeaving((signal) =>
          options.track(
            {
              event: "ui_click",
              properties: { page_name: "settings", area: "account", element: "sign_out" },
            },
            signal,
          ),
        );
      const response = await api.logout();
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
      cancelRead();
      clearSignOutState();
      optedOutInPage = true;
      optional(() => storage.set(optOutKey, "1"));
      optional(() => storage.set(suppressOnceKey, "1", "session"));
      disableGoogleAutoSelect();
      publish(
        {
          ...accountState("signed-out", view.account.guestMode),
          ...(mounted && { pair: "game_signed_out" as const }),
        },
        "logout",
      );
      announce("logout");
    } finally {
      update({ busy: false });
    }
  }

  async function switchWorkspace(id: string) {
    if (mounted) return;
    if (
      view.busy ||
      view.account.state !== "signed-in" ||
      id === view.account.workspace?.id ||
      !view.workspaces.some((workspace) => workspace.id === id)
    )
      return;
    update({ busy: true, message: "" });
    cancelRead();
    try {
      const response = await api.switchWorkspace(id);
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
      update({ busy: false });
    }
  }

  return {
    bindPreview: preview?.bind,
    bindRecheck: recheck?.bind,
    configured: api.configured,
    canSignIn: api.canSignIn,
    billingHandoff: (gameHeader = false) =>
      options.ogsdGame && (!gameHeader || (hadSession && view.account.state !== "signed-in"))
        ? undefined
        : billingHandoff,
    intents,
    start,
    dispose() {
      clearTimeout(switchTimer);
      stopMounted?.();
      preview?.dispose();
      recheck?.dispose();
      if (options.ogsdGame) google.cancel();
      if (mounted || options.ogsdGame) {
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
    popupSignIn: popup?.start,
    align,
    async switchHost() {
      if (!mounted || view.busy) return;
      await signOut();
      if (view.pair === "game_signed_out") mounted.login(true, options.href(), true);
    },
    signOut,
    switchWorkspace,
  };
}
