/**
 * The shell's coordinator for `window.history`, which the shell's router and the mounted
 * product's router share (B2 risk 1). Both are react-router browser routers: each keeps its
 * own position (`history.state.idx`) and learns about changes only from its own calls and
 * from `popstate`. The coordinator keeps them apart where that breaks:
 *
 * - It sees every change: it wraps `pushState`/`replaceState` and listens to `popstate` in the
 *   capture phase, before either router. The shell reads the current URL from here, since its
 *   router does not see the product router's pushes.
 * - `syncRouters()` sends a marked `popstate`, so a product's router picks up a URL the shell
 *   pushed into it (a navigation link to one of the product's pages).
 * - The pop handler decides each traversal (back, forward) before any router sees it. A held
 *   traversal is stopped and reverted with `history.go(-delta)`, both invisible to the routers;
 *   `resume()` replays it later. The shell uses this so that a product's router never sees a
 *   traversal out of its base path: the shell takes the product down first.
 * - How far a traversal goes comes from `history.state.idx`, which react-router's browser
 *   routers write; that is why products must use one (contract §1.2). A traversal to or from an
 *   entry without `idx` (another router, a plain `pushState`, a `#fragment` link) cannot be
 *   placed: it passes unchecked, as it always did, and is reported (`reportUnchecked`: a
 *   warning in development builds, an event in diagnostics builds, nothing yet in production
 *   builds).
 */
import { reportUnchecked } from "../diagnostics.ts";

const SYNTHETIC = new WeakSet<Event>();

/** @internal Exported for its tests; knip --production ignores it. */
export interface PopAttempt {
  from: URL;
  to: URL;
  /** Entries travelled: negative for back. */
  delta: number;
}

/**
 * `hold` stops the traversal; call `resume` to complete it later.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export type PopHandler = (attempt: PopAttempt, resume: () => void) => "pass" | "hold";

export interface HistoryCoordinator {
  /** Called after every change of the URL, whoever made it. */
  subscribe(listener: () => void): () => void;
  /** The current path, query and hash. */
  href(): string;
  /** The current entry's position as react-router records it (`history.state.idx`), if any. */
  index(): number | null;
  /** Makes every router read the URL again, as after a traversal. */
  syncRouters(): void;
  setPopHandler(handler: PopHandler | null): void;
  /** Restores `history` and stops listening (tests). */
  dispose(): void;
}

export function installHistoryCoordinator(win: Window = window): HistoryCoordinator {
  const { history } = win;
  const listeners = new Set<() => void>();
  const currentHref = () => `${win.location.pathname}${win.location.search}${win.location.hash}`;
  const readIndex = (): number | null => {
    const idx = (history.state as { idx?: unknown } | null)?.idx;
    return typeof idx === "number" ? idx : null;
  };
  let href = currentHref();
  let index = readIndex();
  let handler: PopHandler | null = null;
  /** Reverts still to arrive, and a traversal to replay once they have. */
  let reverting = 0;
  let replay: (() => void) | null = null;
  let letThrough = 0;

  /** Completes a held traversal; this one reaches the routers. */
  const replayTraversal = (delta: number) => {
    letThrough += 1;
    history.go(delta);
  };

  const changed = () => {
    href = currentHref();
    index = readIndex();
    for (const listener of listeners) listener();
  };

  const pushState = history.pushState;
  const replaceState = history.replaceState;
  history.pushState = function (...args: Parameters<History["pushState"]>) {
    pushState.apply(this, args);
    changed();
  };
  history.replaceState = function (...args: Parameters<History["replaceState"]>) {
    replaceState.apply(this, args);
    changed();
  };

  const onPop = (event: Event) => {
    if (SYNTHETIC.has(event)) return changed();
    if (reverting > 0) {
      // Our own revert: no router may see it.
      event.stopImmediatePropagation();
      reverting -= 1;
      changed();
      if (reverting === 0 && replay) {
        const run = replay;
        replay = null;
        run();
      }
      return;
    }
    if (letThrough > 0) {
      letThrough -= 1;
      return changed();
    }
    const next = readIndex();
    if (next === null || index === null) {
      const to = currentHref();
      reportUnchecked(
        { type: "traversal-without-index", from: href, to },
        `back or forward from ${href} to ${to} passed unchecked, without the leave flow: an entry without history.state.idx, which react-router's browser router writes (contract §1.2)`,
      );
    }
    const delta = next === null || index === null ? 0 : next - index;
    if (handler && delta !== 0) {
      const attempt = {
        from: new URL(href, win.location.href),
        to: new URL(win.location.href),
        delta,
      };
      let resumed = false;
      const resume = () => {
        if (resumed) return;
        resumed = true;
        if (reverting > 0) replay = () => replayTraversal(delta);
        else replayTraversal(delta);
      };
      if (handler(attempt, resume) === "hold") {
        event.stopImmediatePropagation();
        reverting += 1;
        history.go(-delta);
        return;
      }
    }
    changed();
  };
  win.addEventListener("popstate", onPop, { capture: true });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    href: () => href,
    index: () => index,
    syncRouters() {
      const event = new PopStateEvent("popstate", { state: history.state as unknown });
      SYNTHETIC.add(event);
      win.dispatchEvent(event);
    },
    setPopHandler(next) {
      handler = next;
    },
    dispose() {
      win.removeEventListener("popstate", onPop, { capture: true });
      history.pushState = pushState;
      history.replaceState = replaceState;
      listeners.clear();
    },
  };
}
