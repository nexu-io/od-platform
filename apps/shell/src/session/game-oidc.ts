import { isProductRoute, type SessionAccount } from "@opendesignai/contracts";
import { GAME_AUTH_PREFIX, GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { requestService } from "../service.ts";
import type { createSession } from "./session.ts";
import { silentSignIn } from "./silent.ts";

type State = "checking" | "ready" | "login" | "unavailable";
type Session = ReturnType<typeof createSession>;

export function gameLoginUrl(returnTo: string, silent = false) {
  const params = new URLSearchParams({ returnTo, prompt: silent ? "none" : "login" });
  return GAME_AUTH_PREFIX + "/login?" + params.toString();
}

export function createGameSession(session: Session, clearProjects: () => void) {
  const listeners = new Set<() => void>();
  let state: State = "checking";
  let owner: string | undefined;
  let attempted = false;
  let controller: AbortController | undefined;
  let pendingLogout = Promise.resolve(true);
  let retryLogout = false;

  function publish(next: State) {
    state = next;
    for (const listener of listeners) listener();
  }

  function revoke() {
    clearProjects();
    let cleared = true;
    try {
      const pending = session.intents.read()?.intent.returnTo.split(/[?#]/u, 1)[0];
      if (pending && isProductRoute(GAME_PRODUCT, pending)) session.intents.clear();
    } catch {
      cleared = false;
    }
    retryLogout = false;
    const logout: Promise<boolean> = pendingLogout.then(async () => {
      const result = await requestService(GAME_AUTH_PREFIX + "/logout", {
        method: "POST",
        keepalive: true,
      });
      const revoked = cleared && Boolean(result?.ok || result?.status === 401);
      if (pendingLogout === logout) retryLogout = !revoked;
      return revoked;
    });
    pendingLogout = logout;
    return logout;
  }

  async function check(signal: AbortSignal) {
    const probe = () => requestService(GAME_AUTH_PREFIX + "/me", { signal });
    const revoked = await (retryLogout ? revoke() : pendingLogout);
    if (signal.aborted) return;
    if (!revoked) return publish("unavailable");
    if (!owner) return publish("ready");
    let result = await probe();
    if (signal.aborted) return;
    if (result?.status === 401 && !attempted) {
      attempted = true;
      await silentSignIn(gameLoginUrl(GAME_AUTH_PREFIX + "/silent-complete", true), signal);
      if (signal.aborted) return;
      result = await probe();
    }
    if (signal.aborted) return;
    if (result?.ok) return publish("ready");
    if (result?.status === 403 && !(await revoke())) {
      if (!signal.aborted) publish("unavailable");
      return;
    }
    if (!signal.aborted)
      publish(result?.status === 401 || result?.status === 403 ? "login" : "unavailable");
  }

  function refresh() {
    controller?.abort();
    const view = session.snapshot();
    if (!view.loading && view.account.state === "unavailable") return publish("unavailable");
    publish("checking");
    if (!listeners.size || owner === undefined) return;
    controller = new AbortController();
    const { signal } = controller;
    void check(signal).catch(() => {
      if (!signal.aborted) publish("unavailable");
    });
  }

  function changed(account: SessionAccount) {
    const next =
      account.state === "signed-in"
        ? JSON.stringify([account.user?.id, account.workspace?.id])
        : "";
    if (account.state === "unavailable") {
      controller?.abort();
      publish("unavailable");
      return;
    }
    if (owner === next && state !== "unavailable") return;
    const leaving = owner && owner !== next;
    if (owner !== next) attempted = false;
    owner = next;
    if (leaving) {
      controller?.abort();
      publish("checking");
      void revoke();
    }
    refresh();
  }

  session.subscribe(() => {
    const { loading, account } = session.snapshot();
    if (!loading) changed(account);
  });

  return {
    changed,
    refresh,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        const view = session.snapshot();
        if (!view.loading && (owner === undefined || view.account.state === "unavailable"))
          changed(view.account);
        else refresh();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          controller?.abort();
          state = "checking";
        }
      };
    },
  };
}
