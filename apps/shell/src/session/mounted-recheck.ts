import type { SessionAccount } from "@opendesignai/contracts";
import type { PairState } from "./mounted-session.ts";

type Summary = {
  account: SessionAccount;
  checked?: SessionAccount;
  pair?: PairState | undefined;
};

function sameScope(previous: SessionAccount, current: SessionAccount) {
  return previous.user?.id === current.user?.id && previous.workspace?.id === current.workspace?.id;
}

export function createMountedRecheck(revalidate: (join: boolean) => void) {
  let listeners = new Set<() => void>();
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;

  const pending = () => paused || timer !== undefined;

  function reset() {
    paused = false;
    clearTimeout(timer);
    timer = undefined;
    delay = 1000;
  }

  function dispose() {
    reset();
    listeners.clear();
    listeners = new Set();
  }

  function bind() {
    dispose();
    const active = listeners;
    return {
      context: {
        onSessionConfirmed(listener: () => void) {
          if (listeners === active && typeof listener === "function") active.add(listener);
          return () => {
            active.delete(listener);
          };
        },
      },
      dispose() {
        if (listeners === active) dispose();
      },
    };
  }

  function retain(view: Summary, next: Summary, background: boolean) {
    if (view.pair !== "matched" || (!background && !pending())) return false;
    if (
      next.pair === "unavailable" &&
      next.account.state === "unavailable" &&
      (!next.checked || sameScope(view.account, next.checked))
    ) {
      clearTimeout(timer);
      timer = setTimeout(() => revalidate(true), delay);
      delay = Math.min(delay * 2, 30_000);
      return true;
    }
    const confirm = paused && next.pair === "matched" && sameScope(view.account, next.account);
    reset();
    if (confirm) {
      for (const listener of listeners) {
        try {
          listener();
        } catch (error) {
          console.error("Session confirmation listener failed", error);
        }
      }
    }
    return confirm;
  }

  return {
    bind,
    reset,
    dispose,
    retain,
    pending,
    pause() {
      if (!listeners.size) return false;
      const join = paused;
      paused = true;
      revalidate(join);
      return true;
    },
  };
}
