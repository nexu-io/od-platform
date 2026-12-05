/**
 * How the shell moves between products and its own pages without two routers fighting over
 * one history (B2 risk 1; findings in docs/shell.md). Rules:
 *
 * 1. A product's router only ever sees URLs inside its base path.
 *    - Leaving a product from the shell (navigation links, `chrome@1` `navigate`) is a push
 *      by the shell's router, which the product's router does not hear; the product unmounts.
 *    - Leaving by back/forward: the coordinator holds the traversal before any router sees
 *      it, the shell runs the leave flow, unmounts the product, then replays the traversal.
 * 2. Navigating from the shell into the product that is mounted is always a push, followed by
 *    a `popstate` so the product's router follows. It reaches the product's own blockers as a
 *    traversal of +1; a replace would reach them as 0, which react-router turns into
 *    `history.go(0)`, a reload.
 * 3. Before a product is left the shell emits `leaveRequested`, then honours its leave guard.
 */
import type { LeaveGuards } from "./leave.ts";
import type { HistoryCoordinator } from "./history.ts";
import type { Sessions } from "../products/sessions.ts";

export interface ShellNavigation {
  navigate(to: string, options?: { replace?: boolean }): void;
  back(fallback: string): void;
  /** The product being taken down before a traversal completes; its route renders nothing. */
  leaving(): string | null;
  /**
   * The product's route is gone: its leave, if any, is over. Called by the route itself, so
   * the route cannot render the product again in between: the URL changes before the shell's
   * router renders the new route, and a product mounted then would see a foreign URL.
   */
  left(product: string): void;
  subscribe(listener: () => void): () => void;
}

export interface NavigationOptions {
  router: { navigate(to: string, options?: { replace?: boolean }): Promise<void> };
  history: HistoryCoordinator;
  sessions: Sessions;
  guards: LeaveGuards;
  /** Names of the products that have a route. */
  products: readonly string[];
  goBack(): void;
}

export function createNavigation(options: NavigationOptions): ShellNavigation {
  const { router, history, sessions, guards, products } = options;
  const listeners = new Set<() => void>();
  let leaving: string | null = null;
  let busy = false;
  const setLeaving = (product: string | null) => {
    leaving = product;
    for (const listener of listeners) listener();
  };
  const productOf = (path: string): string | null => {
    const first = new URL(path, "https://shell.invalid").pathname.split("/")[1] ?? "";
    return products.includes(first) ? first : null;
  };
  const confirmLeave = (product: string) =>
    guards.confirmLeave(product, "navigate", (requestId, reason) =>
      sessions.emit(product, "chrome@1", "leaveRequested", { reason, requestId }),
    );

  history.setPopHandler(({ to }, resume) => {
    const mounted = sessions.mounted();
    if (!mounted || productOf(history.href()) !== mounted || productOf(to.pathname) === mounted) {
      return "pass";
    }
    if (busy) return "hold"; // a leave is already in progress; this traversal is dropped
    busy = true;
    void (async () => {
      try {
        if (!(await confirmLeave(mounted))) return;
        setLeaving(mounted);
        await sessions.whenUnmounted(mounted);
        resume();
      } finally {
        busy = false;
      }
    })();
    return "hold";
  });

  const navigate: ShellNavigation["navigate"] = (to, { replace = false } = {}) => {
    if (busy) return;
    const mounted = sessions.mounted();
    const from = mounted && productOf(history.href()) === mounted ? mounted : null;
    const target = productOf(to);
    if (from && target === from) {
      void router.navigate(to).then(() => history.syncRouters());
      return;
    }
    if (!from) {
      void router.navigate(to, { replace });
      return;
    }
    busy = true;
    void confirmLeave(from)
      .then((ok) => (ok ? router.navigate(to, { replace }) : undefined))
      .finally(() => {
        busy = false;
      });
  };

  return {
    navigate,
    back(fallback) {
      const index = history.index();
      if (index !== null && index > 0) options.goBack();
      else navigate(fallback);
    },
    leaving: () => leaving,
    left(product) {
      if (leaving === product) setLeaving(null);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
