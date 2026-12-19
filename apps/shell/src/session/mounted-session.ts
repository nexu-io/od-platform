import { studioHref, studioGame, studioMotion } from "../../../../registry/studio.ts";
import { isInAppPath, isPlainObject } from "@opendesignai/contracts";
import { MOTION_PRODUCT } from "../../../../registry/motion-delivery.ts";
import { shellApi, type MotionMount } from "../../../../registry/shell-mount.ts";
import { studioDocumentPath } from "../routing/studio-path.ts";
import { editorProject, motionPath } from "../routing/motion.ts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { ShellStorage } from "../storage/preference.ts";
import type { ProjectPreview } from "./verified-preview.ts";
import { reviewStudioLogout } from "./studio-logout.ts";
import { intentGeneration } from "./sync.ts";
import { silentSignIn, silentTimeout, syncAmrSession } from "./silent.ts";
import {
  changeKey,
  type LoginChange,
  switchRemaining,
  optOut,
  pending,
  switchKey,
  takeSessionRequest,
} from "./startup-session.ts";

const attempted = "auth.motion-attempt";
const amrAttempted = "auth.motion-amr-attempt";
const explicit = "auth.motion-login";
const shellOptOut = "auth.silent-opt-out";
const states = [
  "matched",
  "game_signed_out",
  "motion_signed_out",
  "account_mismatch",
  "workspace_mismatch",
] as const;
export type PairState =
  | (typeof states)[number]
  | "unavailable"
  | "project_unavailable"
  | "previous_account_project"
  | "logout_pending"
  | "game_logout_pending"
  | "continue"
  | "retry"
  | "choose_account";

export type ProjectAccess = PairState | ProjectPreview;

export function motionReturn(path: string, mount: MotionMount) {
  const game = mount.studio === studioGame.studio;
  const fallback = game ? studioGame.home : mount.mountBase;
  if (!isInAppPath(path)) return fallback;
  if (mount.studio) path = studioHref(path, game ? studioGame.studio : studioMotion.studio);
  const url = new URL(path, mount.exitOrigin);
  if (
    (mount.studio
      ? !studioDocumentPath(url.pathname, mount.mountBase)
      : !motionPath(url.pathname, mount) ||
        /%(?:2e|2f|5c|25|0[ad]|00)/iu.test(url.pathname) ||
        /^\/motion\/_(?:svc|shell)(?:\/|$)/u.test(url.pathname)) ||
    url.searchParams.getAll("returnTo").length > 1
  )
    return fallback;
  const back = url.searchParams.get("returnTo");
  return back === null || isInAppPath(back) ? path : fallback;
}

export function authorizationReturn(mount: MotionMount, search: string) {
  if (mount.studio) return;
  const values = new URLSearchParams(search).getAll("authorizeReturnTo");
  const [value] = values;
  const path = mount.servicePrefix + "/oauth/authorize";
  if (
    values.length !== 1 ||
    !isInAppPath(value) ||
    value.includes("#") ||
    value.split("?")[0] !== path
  )
    return;
  return value;
}

function shared<T>(fn: (store: Storage) => T) {
  try {
    return fn(browserStorage("local"));
  } catch {
    // fail-open: Explicit sign-in is still available when automatic sign-in cannot use storage.
    return undefined;
  }
}

function ticketOwner(raw: string | null) {
  const ticket: unknown = raw && shared(() => JSON.parse(raw));
  return isPlainObject(ticket) && typeof ticket.owner === "string" ? ticket.owner : undefined;
}

const optedOut = () => shared((store) => store.getItem(optOut) === "1");
const revision = () => shared((store) => store.getItem(changeKey) ?? "initial");

export function createMountedSession(
  mount: MotionMount,
  storage: ShellStorage,
  product: string | undefined,
  authService: string | undefined,
) {
  const auth = mount.studio ? studioMotion.services.auth : mount.servicePrefix + "/auth";
  // Mounted registries namespace services.auth under the Motion service prefix.
  const gameAuth = authService?.startsWith(mount.servicePrefix + "/")
    ? authService.slice(mount.servicePrefix.length)
    : authService;
  const amr = serviceEndpoint(gameAuth, "amr-session");

  function claimSync(generation: string | undefined) {
    return shared(() => {
      if (!generation || storage.get(amrAttempted, "session") === generation) return false;
      storage.set(amrAttempted, generation, "session");
      return true;
    });
  }

  const check = async (
    signal: AbortSignal,
    startup?: Promise<Response | null>,
  ): Promise<PairState> => {
    const response = await (startup ?? requestService(shellApi(mount) + "/session", { signal }));
    if (response?.status !== 200) return "unavailable";
    const body = await readResponse(response);
    return states.find((state) => isPlainObject(body) && body.state === state) ?? "unavailable";
  };

  let observed: string | null = null;
  let volatile: string | null = null;
  let switching = false;
  let clearedRevision: string | undefined;
  let last = revision();
  let ownerGeneration = intentGeneration(storage);
  let previousOptOut = optedOut();
  let aligned = false;

  function notify(signedOut: boolean) {
    return shared((store) => {
      if (signedOut) store.removeItem("om:swr:v1:private-scope");
      last = JSON.stringify({ revision: crypto.randomUUID(), signedOut });
      store.setItem(changeKey, last);
      return last;
    });
  }

  function readTicket() {
    return shared((store) => store.getItem(pending)) ?? volatile;
  }

  function clearTicket(raw: string) {
    if (volatile === raw) volatile = null;
    shared((store) => {
      if (store.getItem(pending) === raw) store.removeItem(pending);
    });
  }

  function pendingLogout(generation: string | undefined) {
    const raw = readTicket();
    if (!raw) return null;
    const ticket: unknown = shared(() => JSON.parse(raw));
    if (!isPlainObject(ticket) || ticket.from !== MOTION_PRODUCT) return "game_logout_pending";
    if (mount.studio) return "logout_pending";
    if (ticket.generation === generation && generation !== undefined) return "logout_pending";
    clearTicket(raw);
    return null;
  }

  function beginLogout(retry: boolean, owner?: string) {
    const generation = revision();
    const state = pendingLogout(generation);
    if (generation !== last || (retry ? state !== "logout_pending" : state !== null)) return;
    if (retry && observed !== readTicket()) return;
    const identity = mount.studio && retry ? ticketOwner(observed) : owner;
    if (mount.studio && !identity) return;
    const raw = JSON.stringify({
      ...(mount.studio && { owner: identity }),
      revision: crypto.randomUUID(),
      startedAt: Date.now(),
      from: MOTION_PRODUCT,
      generation,
    });
    const saved = shared((store) => {
      store.setItem(optOut, "1");
      store.setItem(pending, raw);
      return true;
    });
    volatile = saved ? null : raw;
    observed = raw;
    shared(() => {
      storage.set(shellOptOut, "1");
      storage.remove(explicit, "session");
    });
    return { raw, generation, owner: identity };
  }

  async function finishLogout(
    ticket: { raw: string; generation: string | undefined },
    response: Response | null,
  ) {
    const body = await readResponse(response);
    if (readTicket() !== ticket.raw) return "recheck";
    const confirmed = response?.status === 200 && isPlainObject(body) && body.ok === true;
    const changed = ticket.generation !== revision();
    if (mount.studio && response?.status === 409) {
      clearTicket(ticket.raw);
      observed = null;
      return "recheck";
    }
    if (mount.studio && changed) return "recheck";
    if (!confirmed && !changed) return "failed";
    clearTicket(ticket.raw);
    observed = null;
    if (changed) return "recheck";
    notify(true);
    return "confirmed";
  }

  function hostSwitchDelay() {
    const delay = shared(switchRemaining) ?? 0;
    if (!delay) return 0;
    switching = false;
    aligned = false;
    clearedRevision = undefined;
    return delay;
  }

  function pendingTransition() {
    return readTicket() !== null || observed !== null || hostSwitchDelay() > 0;
  }

  function boundaryChanged() {
    const current = intentGeneration(storage);
    return (
      current?.id !== ownerGeneration?.id ||
      current?.stamp !== ownerGeneration?.stamp ||
      (!previousOptOut && optedOut() === true)
    );
  }

  function needsInvalidation() {
    return revision() !== last || pendingTransition() || boundaryChanged();
  }

  function needsLock() {
    if (!ownerGeneration || pendingTransition() || boundaryChanged()) return true;
    const raw = revision();
    if (raw === last) return false;
    const change: unknown = raw && shared(() => JSON.parse(raw));
    return (
      !isPlainObject(change) ||
      change.signedOut !== false ||
      typeof change.revision !== "string" ||
      !change.revision.trim()
    );
  }

  async function verify(
    signal: AbortSignal,
    live: boolean,
    confirmed?: (change: LoginChange) => void,
  ): Promise<PairState> {
    if (!live) ownerGeneration = intentGeneration(storage);
    const nextOptOut = optedOut();
    if (!live || !nextOptOut) previousOptOut = nextOptOut;
    let generation = revision();
    if (last !== generation) {
      switching = false;
      aligned = false;
    }
    last = generation;
    const blocked = pendingLogout(generation);
    observed = readTicket();
    const startup = takeSessionRequest(document, blocked ? undefined : signal);
    const resume =
      switching &&
      clearedRevision !== undefined &&
      clearedRevision === generation &&
      !startup &&
      window.parent === window;
    clearedRevision = undefined;
    if (mount.studio && blocked === "logout_pending" && observed) {
      const raw = observed;
      const owner = ticketOwner(raw);
      const status = owner ? await reviewStudioLogout(owner, signal) : "changed";
      if (signal.aborted || readTicket() !== raw) return "unavailable";
      if (status !== "changed") return status;
      clearTicket(raw);
      observed = null;
    } else if (blocked) return blocked;
    let state: PairState = resume ? "motion_signed_out" : await check(signal, startup);
    if (signal.aborted || state === "unavailable") return state;
    if (mount.studio && state === "motion_signed_out") return state;
    if (state === "game_signed_out") {
      shared(() => storage.remove(attempted, "session"));
      return state;
    }
    const stale = () =>
      signal.aborted ||
      revision() !== generation ||
      readTicket() ||
      hostSwitchDelay() > 0 ||
      boundaryChanged();
    if (stale()) return "unavailable";
    const permitted = shared((store) => {
      const intent = storage.get(explicit, "session");
      if (intent === "host" || (intent === "product" && state === "matched")) {
        const before = confirmed ? store.getItem(changeKey) : null;
        const after = notify(false);
        if (intent === "product" && after) confirmed?.({ before, after });
        generation = revision();
        storage.remove(explicit, "session");
        storage.remove(shellOptOut);
        store.removeItem(optOut);
        previousOptOut = false;
        storage.remove(attempted, "session");
      } else if (store.getItem(optOut) === "1") {
        if (!switching) return false;
      } else if (storage.get(shellOptOut) === "1") storage.remove(shellOptOut);
      if (
        state !== "motion_signed_out" ||
        !generation ||
        storage.get(attempted, "session") === generation
      )
        return false;
      storage.set(attempted, generation, "session");
      return true;
    });
    if (resume && !permitted) {
      state = await check(signal);
      if (stale()) return "unavailable";
    }
    if (state === "motion_signed_out" && permitted && window.parent === window) {
      const complete = auth + "/silent-complete";
      const params = new URLSearchParams({
        prompt: "none",
        hook_id: "silent_sync",
        returnTo: complete,
      });
      const url = auth + "/login?" + params;
      const budgets = switching ? [10_000] : [15_000, 15_000];
      for (const [attempt, budget] of budgets.entries()) {
        const result = await silentSignIn(url, signal, complete, budget);
        if (stale()) return "unavailable";
        state = await check(signal);
        if (stale()) return "unavailable";
        if (state !== "motion_signed_out") break;
        if (result === "miss") return "continue";
        if (result === "login_required") {
          if (attempt !== 0 || !amr || optedOut() !== false || !claimSync(generation)) return state;
          const retry = await syncAmrSession(amr, signal);
          if (stale()) return "unavailable";
          if (!retry) return state;
          await silentSignIn(url, signal, complete, 10_000);
          if (stale()) return "unavailable";
          state = await check(signal);
          if (stale()) return "unavailable";
          if (state === "motion_signed_out") return state;
          break;
        }
        if (result !== silentTimeout || shared((store) => store.getItem(optOut) !== "1") !== true)
          return "retry";
      }
      if (state === "motion_signed_out") return "retry";
    }
    if (state === "matched") {
      switching = false;
      if (aligned) notify(false);
      aligned = false;
    }
    return switching && state === "account_mismatch" ? "choose_account" : state;
  }

  function markLogin(game: boolean) {
    shared(() => storage.set(explicit, game ? "host" : "product", "session"));
  }

  function login(game: boolean, returnTo: string, choose = false) {
    const hostAuth = mount.studio ? studioGame.services.auth : mount.exitOrigin + "/auth";
    markLogin(game);
    const params = new URLSearchParams({ returnTo: motionReturn(returnTo, mount) });
    if (game || choose) params.set("prompt", "login");
    if (game && choose) params.set("switch", "1");
    location.assign((game ? hostAuth : auth) + "/login?" + params);
  }

  async function align(workspace: boolean, signal: AbortSignal) {
    const url = workspace
      ? serviceEndpoint(product, "account/workspaces/switch")
      : auth + "/logout";
    const response = await requestService(url, {
      signal,
      method: "POST",
      priority: "high",
      ...(workspace && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "game" }),
      }),
    });
    const body = await readResponse(response);
    if (response?.status !== 200 || !isPlainObject(body) || body.ok !== true || signal.aborted)
      return false;
    aligned = true;
    if (!workspace) {
      switching = true;
      clearedRevision = body.state === "motion_signed_out" ? (last ?? undefined) : undefined;
      shared(() => storage.remove(attempted, "session"));
    }
    return true;
  }

  function project(href: string) {
    if (authorizationReturn(mount, new URL(href, mount.exitOrigin).search)) return;
    return editorProject(mount, href);
  }

  async function verifyProject(
    id: string | undefined,
    signal: AbortSignal,
  ): Promise<ProjectAccess> {
    if (id === undefined) return "matched";
    const endpoint = serviceEndpoint(product, "preview/open");
    if (!endpoint || !id) return "unavailable";
    const response = await requestService(endpoint + "?" + new URLSearchParams({ projectId: id }), {
      method: "POST",
      signal,
    });
    if (!response) return "unavailable";
    const verifiedAt = Date.now();
    const body = await readResponse(response);
    if (
      response.status === 403 &&
      isPlainObject(body) &&
      (body.state === "account_mismatch" || body.state === "workspace_mismatch")
    )
      return body.state;
    if (response.status === 401)
      return isPlainObject(body) && body.state === "game_signed_out"
        ? "game_signed_out"
        : "motion_signed_out";
    if ([403, 404, 410].includes(response.status)) return "project_unavailable";
    return response.status === 200 &&
      isPlainObject(body) &&
      body.ok === true &&
      body.projectId === id
      ? { projectId: id, body, verifiedAt }
      : "unavailable";
  }

  function listen(invalidate: () => void, refresh: () => void) {
    const changed = (event: StorageEvent) => {
      if (event.key === changeKey) {
        if (last === revision()) return;
        return refresh();
      } else if (event.key === optOut && event.newValue === null) return refresh();
      else if (
        event.key !== optOut &&
        event.key !== pending &&
        event.key !== null &&
        event.key !== switchKey
      )
        return;
      invalidate();
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) invalidate();
      else if (needsInvalidation()) refresh();
    };
    window.addEventListener("storage", changed);
    window.addEventListener("online", refresh);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pageshow", restore);
    };
  }
  return {
    verify,
    project,
    verifyProject,
    login,
    markLogin,
    canLogin(pair: PairState | undefined) {
      return (
        pair !== undefined &&
        [
          "matched",
          "game_signed_out",
          "motion_signed_out",
          "continue",
          "retry",
          "choose_account",
        ].includes(pair)
      );
    },
    cancelLogin: () => storage.remove(explicit, "session"),
    align,
    logoutPending: () => readTicket() !== null,
    beginLogout,
    finishLogout,
    hostSwitchDelay,
    needsInvalidation,
    needsLock,
    listen,
  };
}
