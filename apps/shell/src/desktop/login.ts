import { isPlainObject } from "@opendesignai/contracts";
import type { DesktopHost } from "./host.ts";

export function desktopLogin(
  host: DesktopHost | undefined,
  handlers: {
    pending(): void;
    authenticated(): Promise<void>;
    canceled(failed: boolean): void;
  },
) {
  if (
    !host?.hasMethod("account", "startBrowserLogin") ||
    !host.hasMethod("account", "getLoginState")
  )
    return;

  let active = false;
  let revision = 0;
  let attempt = 0;
  let lastCompletion: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function finish() {
    active = false;
    clearTimeout(timer);
  }

  function pending() {
    if (active) return;
    active = true;
    attempt++;
    handlers.pending();
    timer = setTimeout(() => {
      finish();
      handlers.canceled(true);
    }, 6 * 60_000);
  }

  function apply(payload: unknown, initial = false) {
    if (!isPlainObject(payload)) return;
    switch (payload.status) {
      case "pending":
      case "exchanging":
        pending();
        break;
      case "authenticated":
        if (
          !initial &&
          (active || (payload.completedAt !== undefined && payload.completedAt !== lastCompletion))
        ) {
          finish();
          void handlers.authenticated();
        }
        lastCompletion = payload.completedAt;
        break;
      case "error":
      case "canceled":
      case "idle":
        if (active) {
          finish();
          handlers.canceled(payload.status === "error");
        }
        break;
    }
  }

  const unsubscribe = host.subscribe("account", "state", (payload) => {
    revision++;
    apply(payload);
  });
  if (!unsubscribe) return;

  return {
    async start() {
      const current = revision;
      const state = await host.invoke("account", "getLoginState");
      if (current === revision) apply(state, true);
    },
    async signIn(returnPath: string) {
      if (active) return;
      revision++;
      pending();
      const current = attempt;
      const result = await host.invoke("account", "startBrowserLogin", { returnPath });
      if (current !== attempt || !active) return;
      if (
        !isPlainObject(result) ||
        !["browser-handoff", "in-window"].includes(String(result.mode))
      ) {
        finish();
        handlers.canceled(true);
      }
    },
    dispose() {
      unsubscribe();
      finish();
    },
  };
}
