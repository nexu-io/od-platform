import { isInAppPath, isPlainObject } from "@opendesignai/contracts";
import type { MotionMount } from "../../../../registry/shell-mount.ts";
import { motionPath } from "../routing/motion.ts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { silentSignIn } from "./silent.ts";

const changeKey = "om:account-change";
const optOut = "om_od_silent_signin_opt_out";
const pending = "ogsd.logoutPending.v1";
const attempted = "auth.motion-attempt";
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
  | "logout_pending"
  | "continue"
  | "retry"
  | "choose_account";

export function motionReturn(path: string, mount: MotionMount) {
  if (!isInAppPath(path)) return mount.mountBase;
  const url = new URL(path, mount.exitOrigin);
  if (
    !motionPath(url.pathname) ||
    /%(?:2e|2f|5c|25|0[ad]|00)/iu.test(url.pathname) ||
    /^\/motion\/_(?:svc|shell)(?:\/|$)/u.test(url.pathname) ||
    url.searchParams.getAll("returnTo").length > 1
  )
    return mount.mountBase;
  const back = url.searchParams.get("returnTo");
  return back === null || isInAppPath(back) ? path : mount.mountBase;
}

export function authorizationReturn(mount: MotionMount, search: string) {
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

const revision = () => shared((store) => store.getItem(changeKey) ?? "initial");

export function createMountedSession(
  mount: MotionMount,
  storage: ShellStorage,
  product: string | undefined,
) {
  const auth = mount.servicePrefix + "/auth";
  const check = async (signal: AbortSignal): Promise<PairState> => {
    const response = await requestService(mount.shellAssetPrefix + "/session", { signal });
    if (response?.status !== 200) return "unavailable";
    const body = await readResponse(response);
    return states.find((state) => isPlainObject(body) && body.state === state) ?? "unavailable";
  };

  let logout: string | null = null;
  let switching = false;
  let last = revision();
  let logoutGeneration: string | undefined;
  let aligned = false;

  function notify(signedOut: boolean) {
    shared((store) => {
      if (signedOut) store.removeItem("om:swr:v1:private-scope");
      last = JSON.stringify({ revision: crypto.randomUUID(), signedOut });
      store.setItem(changeKey, last);
    });
  }

  function beginLogout() {
    const current = revision();
    if (logout && logoutGeneration !== current) return false;
    logoutGeneration = current;
    logout = JSON.stringify({
      revision: crypto.randomUUID(),
      startedAt: Date.now(),
      from: "motion",
    });
    shared((store) => {
      store.setItem(optOut, "1");
      store.setItem(pending, logout!);
      storage.set(shellOptOut, "1");
      storage.remove(explicit, "session");
    });
    return true;
  }

  async function finishLogout(response: Response | null) {
    const body = await readResponse(response);
    if (response?.status !== 200 || !isPlainObject(body) || body.ok !== true) return false;
    const ticket = logout;
    logout = null;
    const current = shared((store) => store.getItem(pending));
    if (logoutGeneration !== revision() || (current && current !== ticket)) return false;
    shared((store) => store.removeItem(pending));
    notify(true);
    return true;
  }

  async function verify(signal: AbortSignal): Promise<PairState> {
    if (logout || shared((store) => store.getItem(pending))) return "logout_pending";
    let generation = revision();
    let state = await check(signal);
    if (signal.aborted || state === "unavailable") return state;
    if (state === "game_signed_out") {
      shared(() => storage.remove(attempted, "session"));
      return state;
    }
    if (generation !== revision() || shared((store) => store.getItem(pending)))
      return "unavailable";
    const permitted = shared((store) => {
      const intent = storage.get(explicit, "session");
      if (intent === "host" || (intent === "product" && state === "matched")) {
        notify(false);
        generation = revision();
        storage.remove(explicit, "session");
        storage.remove(shellOptOut);
        store.removeItem(optOut);
        storage.remove(attempted, "session");
      } else if (store.getItem(optOut) === "1") return false;
      if (storage.get(shellOptOut) === "1") storage.remove(shellOptOut);
      if (state === "matched") storage.remove(attempted, "session");
      if (state !== "motion_signed_out" || !generation || storage.get(attempted, "session") === "1")
        return false;
      storage.set(attempted, "1", "session");
      return true;
    });
    if (state === "motion_signed_out" && permitted && window.parent === window) {
      const complete = auth + "/silent-complete";
      const params = new URLSearchParams({
        prompt: "none",
        hook_id: "silent_sync",
        returnTo: complete,
      });
      const result = await silentSignIn(auth + "/login?" + params, signal, complete);
      if (signal.aborted || revision() !== generation) return "unavailable";
      state = await check(signal);
      if (state === "motion_signed_out") {
        if (result === "miss") return "continue";
        if (result !== "login_required") return "retry";
      }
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
    markLogin(game);
    const params = new URLSearchParams({ returnTo: motionReturn(returnTo, mount) });
    if (game || choose) params.set("prompt", "login");
    if (game && choose) params.set("switch", "1");
    location.assign((game ? mount.exitOrigin + "/auth" : auth) + "/login?" + params);
  }

  async function align(workspace: boolean, signal: AbortSignal) {
    const url = workspace
      ? serviceEndpoint(product, "account/workspaces/switch")
      : auth + "/logout";
    const response = await requestService(url, {
      signal,
      method: "POST",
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
      shared(() => storage.remove(attempted, "session"));
    }
    return true;
  }

  function listen(invalidate: () => void, refresh: () => void) {
    const changed = (event: StorageEvent) => {
      if (event.key === changeKey) {
        const current = revision();
        if (last === current) return;
        last = current;
      } else if (event.key !== optOut && event.key !== pending && event.key !== null) return;
      if (!shared((store) => store.getItem(pending))) logout = null;
      invalidate();
    };
    window.addEventListener("storage", changed);
    window.addEventListener("online", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }
  return {
    verify,
    login,
    markLogin,
    cancelLogin: () => storage.remove(explicit, "session"),
    align,
    beginLogout,
    finishLogout,
    listen,
  };
}
