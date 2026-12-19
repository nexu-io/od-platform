import { studioHref, studioSettings, within, type StudioApp } from "../../../../registry/studio.ts";
import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { isInAppPath, isProductRoute } from "@opendesignai/contracts";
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
import { gameStudioPath } from "../../../../registry/ogsd-game.ts";
import type { MotionMount } from "../../../../registry/shell-mount.ts";
import { motionExit } from "./motion.ts";
import type { LeaveGuards } from "./leave.ts";
import type { HistoryCoordinator } from "./history.ts";
import type { Sessions } from "../products/sessions.ts";

export interface ShellNavigation {
  navigate(to: string, options?: { replace?: boolean; onNavigated?: () => void }): void;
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
  studio?: StudioApp | undefined;
  ogsdGame?: boolean | undefined;
  mount?: MotionMount | undefined;
  router: { navigate(to: string, options?: { replace?: boolean }): Promise<void> };
  history: HistoryCoordinator;
  sessions: Sessions;
  guards: LeaveGuards;
  /** Names of the products that have a route. */
  products: readonly string[];
  redirect?: (location: URL) => string | null;
  goBack(): void;
  afterProductLeave?(): void;
}

export function createNavigation(options: NavigationOptions): ShellNavigation {
  const { router, history, sessions, guards, products } = options;
  const studio = options.studio && studioSettings(options.studio);
  const listeners = new Set<() => void>();
  let leaving: string | null = null;
  let busy = false;
  const setLeaving = (product: string | null) => {
    leaving = product;
    for (const listener of listeners) listener();
  };
  const destination = (url: URL) => {
    const { pathname, searchParams } = url;
    if (
      products.includes(GAME_PRODUCT) &&
      (isProductRoute(GAME_PRODUCT, pathname) ||
        /^\/game(?:\/|$)/u.test(pathname) ||
        (pathname === "/" && searchParams.get("page") === GAME_PRODUCT))
    )
      return options.redirect?.(url);
  };
  const owner = (url: URL) => productOf(destination(url) ?? url.pathname);
  const productOf = (path: string): string | null => {
    const pathname = new URL(path, "https://shell.invalid").pathname;
    if (studio) return within(pathname, studio.mountBase) ? studio.studio : null;
    return products.find((name) => isProductRoute(name, pathname)) ?? null;
  };
  const confirmLeave = (product: string) =>
    guards.confirmLeave(product, "navigate", (requestId, reason) =>
      sessions.emit(product, "chrome@1", "leaveRequested", { reason, requestId }),
    );

  history.setPopHandler(
    ({ from, to }, resume) => {
      if (busy) return "hold";
      const mounted = sessions.mounted();
      if (!mounted || owner(from) !== mounted || owner(to) === mounted) {
        return "pass";
      }
      busy = true;
      void (async () => {
        try {
          if (!(await history.whenRestored()) || !(await confirmLeave(mounted))) return;
          sessions.captureScroll(mounted);
          setLeaving(mounted);
          await sessions.whenUnmounted(mounted);
          if (!(await resume())) setLeaving(null);
        } catch (error) {
          if (leaving === mounted) setLeaving(null);
          console.error("[od-shell] History navigation failed", error);
        } finally {
          busy = false;
        }
      })();
      return "hold";
    },
    () => busy,
  );

  const navigate: ShellNavigation["navigate"] = (to, { replace = false, onNavigated } = {}) => {
    if (busy) return;
    if ((studio || options.ogsdGame) && !isInAppPath(to)) return;
    if (studio) to = studioHref(to, studio.studio);
    const outside =
      options.ogsdGame &&
      (studio ? !productOf(to) : !gameStudioPath(new URL(to, "https://shell.invalid").pathname));
    if (!outside) to = destination(new URL(to, "https://shell.invalid")) ?? to;
    const mounted = sessions.mounted();
    const before = history.href();
    const from =
      mounted && owner(new URL(before, "https://shell.invalid")) === mounted ? mounted : null;
    const exit = outside ? to : options.mount && motionExit(options.mount, to, before);
    const target = exit ? null : productOf(to);
    busy = true;
    void (async () => {
      let sync = false;
      try {
        if (from && target !== from && !(await confirmLeave(from))) return;
        if (!(await history.whenRestored())) return;
        if (exit) {
          if (history.href() !== before) return;
          if (from) sessions.captureScroll(from);
          if (replace) location.replace(exit);
          else location.assign(exit);
          onNavigated?.();
          return;
        }
        if (from && target === from) {
          await router.navigate(to);
          sync = await history.whenRestored();
        } else {
          if (from) sessions.captureScroll(from);
          await router.navigate(to, { replace });
          if (from) {
            await sessions.whenUnmounted(from);
            if (history.href() !== before) options.afterProductLeave?.();
          }
        }
      } finally {
        busy = false;
        if (sync) history.syncRouters();
      }
      if (onNavigated && (history.href() !== before || history.href() === to)) onNavigated();
    })().catch((error: unknown) => {
      console.error("[od-shell] Shell navigation failed", error);
    });
  };

  return {
    navigate,
    back(fallback) {
      if (busy) return;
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
