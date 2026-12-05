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
 *   traversal is stopped and reverted, both invisible to the routers. `resume()` replays it
 *   after the product is down, using the Navigation API's entry key when available.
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
export type PopHandler = (attempt: PopAttempt, resume: () => Promise<boolean>) => "pass" | "hold";

export interface HistoryCoordinator {
  /** Called after every change of the URL, whoever made it. */
  subscribe(listener: () => void): () => void;
  /** The current path, query and hash. */
  href(): string;
  /** The current entry's position as react-router records it (`history.state.idx`), if any. */
  index(): number | null;
  /** Makes every router read the URL again, as after a traversal. */
  syncRouters(): void;
  setPopHandler(handler: PopHandler | null, blocked?: () => boolean): void;
  whenRestored(): Promise<boolean>;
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
  const navigation = win.navigation;
  const currentEntry = () => ({
    href: currentHref(),
    index: readIndex(),
    key: navigation?.currentEntry?.key,
  });
  type Entry = ReturnType<typeof currentEntry>;
  type Traversal = {
    target: Entry;
    done: ReturnType<typeof Promise.withResolvers<boolean>>;
    publish: boolean;
  };
  let entry = currentEntry();
  let handler: PopHandler | null = null;
  let blocked: (() => boolean) | undefined;
  let traversal: Traversal | null = null;

  const changed = () => {
    entry = currentEntry();
    for (const listener of listeners) listener();
  };

  const go = history.go;
  const back = history.back;
  const forward = history.forward;
  const startTraversal = (move: Traversal, delta: number) => {
    traversal = move;
    const { key } = move.target;
    if (navigation && key !== undefined) {
      // A relative go() can start at a different entry when several browser traversals overlap.
      const { committed, finished } = navigation.traverseTo(key);
      void (finished ?? committed)?.catch(() => {
        if (traversal !== move) return;
        traversal = null;
        move.done.resolve(false);
      });
    } else {
      go.call(history, delta);
    }
  };
  history.go = (delta) => {
    if (!blocked?.() && !traversal) go.call(history, delta);
  };
  history.back = () => history.go(-1);
  history.forward = () => history.go(1);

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
    const next = currentEntry();
    if (traversal) {
      const { target, publish, done } = traversal;
      const arrived = target.key
        ? next.key === target.key
        : next.index === target.index && next.href === target.href;
      if (!arrived || !publish) event.stopImmediatePropagation();
      if (arrived) {
        traversal = null;
        if (publish) changed();
        done.resolve(true);
      }
      return;
    }
    const from = entry;
    const delta = next.index === null || from.index === null ? null : next.index - from.index;
    if (delta === null) {
      reportUnchecked(
        { type: "traversal-without-index", from: from.href, to: next.href },
        `back or forward from ${from.href} to ${next.href} passed unchecked, without the leave flow: an entry without history.state.idx, which react-router's browser router writes (contract §1.2)`,
      );
    }
    if (handler && delta) {
      const attempt = {
        from: new URL(from.href, win.location.href),
        to: new URL(win.location.href),
        delta,
      };
      const restored = Promise.withResolvers<boolean>();
      const rollback = { target: from, publish: false, done: restored };
      traversal = rollback;
      let resumed: Promise<boolean> | undefined;
      const resume = () =>
        (resumed ??= restored.promise.then((ok) => {
          if (
            !ok ||
            entry.index !== from.index ||
            entry.href !== from.href ||
            entry.key !== from.key
          ) {
            return false;
          }
          const done = Promise.withResolvers<boolean>();
          startTraversal({ target: next, publish: true, done }, delta);
          return done.promise;
        }));
      if (handler(attempt, resume) === "hold") {
        event.stopImmediatePropagation();
        startTraversal(rollback, -delta);
        return;
      }
      traversal = null;
    }
    changed();
  };
  win.addEventListener("popstate", onPop, { capture: true });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    href: () => entry.href,
    index: () => entry.index,
    syncRouters() {
      const event = new PopStateEvent("popstate", { state: history.state as unknown });
      SYNTHETIC.add(event);
      win.dispatchEvent(event);
    },
    setPopHandler(next, isBlocked) {
      handler = next;
      blocked = isBlocked;
    },
    whenRestored: () => traversal?.done.promise ?? Promise.resolve(true),
    dispose() {
      win.removeEventListener("popstate", onPop, { capture: true });
      history.pushState = pushState;
      history.replaceState = replaceState;
      history.go = go;
      history.back = back;
      history.forward = forward;
      traversal?.done.resolve(false);
      traversal = null;
      listeners.clear();
    },
  };
}
