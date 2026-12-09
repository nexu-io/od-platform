// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportUnchecked, type ShellEvent } from "../diagnostics.ts";
import { installHistoryCoordinator, type HistoryCoordinator, type PopHandler } from "./history.ts";

vi.mock("../diagnostics.ts", () => ({
  reportUnchecked: vi.fn<(event: ShellEvent, warning: string) => void>(),
}));

const ORIGIN = "https://shell.test";

/**
 * A window with the history behaviour the coordinator depends on, as browsers have it:
 * `pushState`/`replaceState` fire nothing, `go()` moves later and then fires `popstate`.
 */
class FakeWindow extends EventTarget {
  entries: { url: URL; state: unknown }[] = [{ url: new URL(`${ORIGIN}/`), state: { idx: 0 } }];
  position = 0;
  navigation?: {
    currentEntry: { key: string; id?: string };
    traverseTo(key: string): { committed: Promise<void>; finished: Promise<void> };
  };
  readonly location = {
    get pathname() {
      return view.current().url.pathname;
    },
    get search() {
      return view.current().url.search;
    },
    get hash() {
      return view.current().url.hash;
    },
    get href() {
      return view.current().url.href;
    },
  };
  readonly history = {
    get state() {
      return view.current().state;
    },
    pushState(state: unknown, _unused: string, url: string) {
      view.entries.splice(view.position + 1, Infinity, { url: new URL(url, ORIGIN), state });
      view.position += 1;
    },
    replaceState(state: unknown, _unused: string, url: string) {
      view.entries[view.position] = { url: new URL(url, ORIGIN), state };
    },
    go(delta: number) {
      setTimeout(() => {
        const next = view.position + delta;
        if (delta === 0 || next < 0 || next >= view.entries.length) return;
        view.position = next;
        view.dispatchEvent(new PopStateEvent("popstate", { state: view.current().state }));
      }, 0);
    },
  };

  current() {
    return this.entries[this.position]!;
  }
}

let view: FakeWindow;
let coordinator: HistoryCoordinator | undefined;

/** A router as react-router has one: it pushes with `idx` and hears only `popstate`. */
function router(win: FakeWindow) {
  const heard: string[] = [];
  win.addEventListener("popstate", () => heard.push(win.location.pathname));
  return {
    heard,
    push(path: string) {
      const idx = (win.history.state as { idx: number }).idx + 1;
      win.history.pushState({ idx }, "", path);
    },
  };
}

function setup(paths: string[] = [], navigation?: FakeWindow["navigation"]) {
  view = new FakeWindow();
  if (navigation) view.navigation = navigation;
  const browserGo = view.history.go;
  coordinator = installHistoryCoordinator(view as unknown as Window);
  const products = router(view);
  for (const path of paths) products.push(path);
  return { history: coordinator, router: products, browserGo };
}

async function settled() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  coordinator?.dispose();
  coordinator = undefined;
  vi.mocked(reportUnchecked).mockClear();
});

describe("installHistoryCoordinator", () => {
  it("distinguishes replaced entries without changing the scroll key of a Navigation API slot", () => {
    const currentEntry = { key: "slot", id: "first" };
    const { history } = setup([], {
      currentEntry,
      traverseTo: () => ({ committed: Promise.resolve(), finished: Promise.resolve() }),
    });
    expect(history.entryKey()).toBe("slot");
    expect(history.entryId()).toBe("first");
    currentEntry.id = "replacement";
    view.history.replaceState({ idx: 0 }, "", "/");
    expect(history.entryKey()).toBe("slot");
    expect(history.entryId()).toBe("replacement");
  });

  it("sees pushes and replaces from any router", () => {
    const { history, router: alpha } = setup();
    const listener = vi.fn<() => void>();
    history.subscribe(listener);
    alpha.push("/alpha/explore?q=1#top");
    expect(history.href()).toBe("/alpha/explore?q=1#top");
    expect(history.index()).toBe(1);
    view.history.replaceState({ idx: 1 }, "", "/alpha/editor");
    expect(history.href()).toBe("/alpha/editor");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("reports no index for an entry react-router did not create", () => {
    const { history } = setup();
    view.history.replaceState(null, "", "/elsewhere");
    expect(history.index()).toBeNull();
  });

  it("lets routers re-read the URL with a popstate the pop handler never sees", () => {
    const { history, router: alpha } = setup(["/alpha"]);
    const handler = vi.fn<PopHandler>(() => "hold");
    history.setPopHandler(handler);
    history.syncRouters();
    expect(alpha.heard).toEqual(["/alpha"]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("asks the pop handler about every traversal and passes what it lets through", async () => {
    const { history, router: alpha } = setup(["/alpha", "/alpha/explore"]);
    const handler = vi.fn<PopHandler>(() => "pass");
    history.setPopHandler(handler);
    view.history.go(-2);
    await settled();
    expect(handler).toHaveBeenCalledOnce();
    const [attempt] = handler.mock.calls[0]!;
    expect(attempt.from.pathname).toBe("/alpha/explore");
    expect(attempt.to.pathname).toBe("/");
    expect(attempt.delta).toBe(-2);
    expect(alpha.heard).toEqual(["/"]);
    expect(history.href()).toBe("/");
  });

  it("hides a held traversal and its revert from the routers, and replays it on resume", async () => {
    const { history, router: alpha } = setup(["/alpha", "/beta"]);
    const held: (() => Promise<boolean>)[] = [];
    history.setPopHandler((_attempt, resume) => {
      held.push(resume);
      return "hold";
    });
    view.history.go(-1);
    await settled();
    expect(alpha.heard).toEqual([]);
    expect(view.location.pathname).toBe("/beta");
    expect(history.href()).toBe("/beta");

    history.setPopHandler(null);
    expect(held).toHaveLength(1);
    void held[0]?.();
    void held[0]?.();
    await settled();
    expect(alpha.heard).toEqual(["/alpha"]);
    expect(history.href()).toBe("/alpha");
  });

  it("waits for the revert before it replays a traversal resumed at once", async () => {
    const { history, router: alpha } = setup(["/alpha", "/beta"]);
    history.setPopHandler((_attempt, resume) => {
      void resume();
      return "hold";
    });
    view.history.go(-1);
    await settled();
    expect(alpha.heard).toEqual(["/alpha"]);
    expect(view.location.pathname).toBe("/alpha");
  });

  it("restores a held entry when a second browser Back shifts the pending rollback", async () => {
    vi.useFakeTimers();
    try {
      const { history, router: alpha, browserGo } = setup(["/alpha", "/beta"]);
      const handler = vi.fn<PopHandler>(() => "hold");
      history.setPopHandler(handler, () => true);
      browserGo(-1);
      browserGo(-1);

      await vi.advanceTimersByTimeAsync(0);
      const restored = history.whenRestored();
      expect(view.location.pathname).toBe("/");
      await vi.runAllTimersAsync();

      await expect(Promise.race([restored, Promise.resolve("pending")])).resolves.toBe(true);
      expect(view.location.pathname).toBe("/beta");
      expect(history.href()).toBe("/beta");
      expect(handler).toHaveBeenCalledOnce();
      expect(alpha.heard).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a held traversal when the relative rollback never emits popstate", async () => {
    vi.useFakeTimers();
    try {
      const { history, browserGo } = setup();
      view.history.pushState({ idx: 2 }, "", "/beta");
      history.setPopHandler(() => "hold");
      browserGo(-1);

      await vi.advanceTimersByTimeAsync(0);
      const restored = history.whenRestored();
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(Promise.race([restored, Promise.resolve("pending")])).resolves.toBe(false);
      expect(history.href()).toBe("/");
      await expect(history.whenRestored()).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops correcting when history indexes repeatedly lead to the wrong entry", async () => {
    vi.useFakeTimers();
    try {
      const { history, browserGo } = setup(["/alpha", "/beta", "/gamma"]);
      view.entries[1]!.state = { idx: 2 };
      view.entries[2]!.state = { idx: 4 };
      history.setPopHandler(() => "hold");
      browserGo(-1);

      await vi.advanceTimersByTimeAsync(0);
      const restored = history.whenRestored();
      await vi.advanceTimersByTimeAsync(100);

      await expect(Promise.race([restored, Promise.resolve("pending")])).resolves.toBe(false);
      expect(history.href()).toBe(view.location.pathname);
      expect(history.index()).toBe((view.history.state as { idx: number }).idx);
      await expect(history.whenRestored()).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes the latest entry when the Navigation API aborts a rollback", async () => {
    const committed = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const traverseTo = vi.fn<NonNullable<FakeWindow["navigation"]>["traverseTo"]>(() => ({
      committed: committed.promise,
      finished: finished.promise,
    }));
    const { history, browserGo } = setup(["/alpha", "/beta"], {
      get currentEntry() {
        return { key: `key-${view.position}` };
      },
      traverseTo,
    });
    const listener = vi.fn<() => void>();
    history.subscribe(listener);
    history.setPopHandler(() => "hold");
    browserGo(-1);
    browserGo(-1);
    await settled();

    expect(traverseTo).toHaveBeenCalledWith("key-2");
    expect(history.href()).toBe("/beta");
    expect(view.location.pathname).toBe("/");
    const restored = history.whenRestored();
    const abort = new DOMException("Traversal superseded", "AbortError");
    committed.reject(abort);
    finished.reject(abort);

    await expect(restored).resolves.toBe(false);
    expect(history.href()).toBe("/");
    expect(history.index()).toBe(0);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("passes traversals between entries without an index, and reports each one", async () => {
    const { history, router: alpha } = setup(["/alpha"]);
    view.history.pushState(null, "", "/plain#section");
    const handler = vi.fn<PopHandler>(() => "hold");
    history.setPopHandler(handler);
    view.history.go(-1);
    await settled();
    view.history.go(1);
    await settled();
    // Not a react-router entry on one side: the shell cannot tell how far the traversal goes,
    // so it lets it through, as before, but no longer silently.
    expect(handler).not.toHaveBeenCalled();
    expect(alpha.heard).toEqual(["/alpha", "/plain"]);
    const warning = expect.stringContaining("passed unchecked, without the leave flow") as string;
    expect(vi.mocked(reportUnchecked).mock.calls).toEqual([
      [{ type: "traversal-without-index", from: "/plain#section", to: "/alpha" }, warning],
      [{ type: "traversal-without-index", from: "/alpha", to: "/plain#section" }, warning],
    ]);
  });

  it("reports nothing for traversals it can place, its own reverts and replays", async () => {
    const { history } = setup(["/alpha", "/beta"]);
    history.setPopHandler((_attempt, resume) => {
      void resume();
      return "hold";
    });
    view.history.go(-1);
    await settled();
    history.syncRouters();
    expect(history.href()).toBe("/alpha");
    expect(reportUnchecked).not.toHaveBeenCalled();
  });

  it("restores history and stops listening on dispose", async () => {
    const original = new FakeWindow();
    const { pushState } = original.history;
    view = original;
    const history = installHistoryCoordinator(view as unknown as Window);
    const listener = vi.fn<() => void>();
    history.subscribe(listener);
    history.dispose();
    expect(view.history.pushState).toBe(pushState);
    view.history.pushState({ idx: 1 }, "", "/after");
    view.history.go(-1);
    await settled();
    expect(listener).not.toHaveBeenCalled();
  });
});
