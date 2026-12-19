import { chromeProvider } from "../bridge/chrome.ts";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { studioGame, studioMotion, type StudioApp } from "../../../../registry/studio.ts";
import { motionMount, type MotionMount } from "../../../../registry/shell-mount.ts";
import { describe, expect, it, vi } from "vitest";
import type { HistoryCoordinator, PopAttempt, PopHandler } from "./history.ts";
import { createLeaveGuards } from "./leave.ts";
import { createNavigation } from "./navigation.ts";
import { createSessions, type SessionEntry } from "../products/sessions.ts";

const ORIGIN = "https://shell.test";

function setup(
  href: string,
  mounted: string | null,
  index: number | null = 1,
  redirect?: (location: URL) => string | null,
  mount?: MotionMount,
  studio?: StudioApp,
  ogsdGame = false,
) {
  let current = href;
  let popHandler: PopHandler | null = null;
  const historyListeners = new Set<() => void>();
  const history: HistoryCoordinator = {
    subscribe(listener) {
      historyListeners.add(listener);
      return () => historyListeners.delete(listener);
    },
    href: () => current,
    index: () => index,
    entryKey: () => "default",
    entryId: () => "default",
    syncRouters: vi.fn<() => void>(),
    whenRestored: async () => true,
    setPopHandler(handler) {
      popHandler = handler;
    },
    dispose() {},
  };
  const sessions = createSessions();
  const emitted: string[] = [];
  const disposed = Promise.withResolvers<void>();
  const release = mounted
    ? sessions.register(mounted, {
        emit(_capability, event) {
          emitted.push(event);
          return 1;
        },
        disposed: disposed.promise,
      } satisfies SessionEntry)
    : null;
  const unmount = () => {
    release?.();
    disposed.resolve();
  };
  const ask = vi.fn<(message: string) => boolean>(() => true);
  const guards = createLeaveGuards(ask, 0);
  const router = {
    navigate: vi.fn<(to: string, options?: { replace?: boolean }) => Promise<void>>(async (to) => {
      current = to;
      for (const listener of historyListeners) listener();
    }),
  };
  const goBack = vi.fn<() => void>();
  const afterProductLeave = vi.fn<() => void>();
  const navigation = createNavigation({
    router,
    history,
    sessions,
    guards,
    mount,
    studio,
    ogsdGame: ogsdGame || studio === studioGame.studio,
    products: mount ? ["motion"] : ["alpha", "beta", "game", "motion"],
    ...(redirect && { redirect }),
    goBack,
    afterProductLeave,
  });
  const traverse = (to: string, delta = -1) => {
    const attempt: PopAttempt = { from: new URL(current, ORIGIN), to: new URL(to, ORIGIN), delta };
    const resume = vi.fn<() => Promise<boolean>>(async () => true);
    return { decision: popHandler?.(attempt, resume), resume };
  };
  return {
    navigation,
    router,
    history,
    guards,
    ask,
    emitted,
    unmount,
    traverse,
    goBack,
    afterProductLeave,
  };
}

async function settled() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("createNavigation", () => {
  it("resolves Game aliases and Motion bookmarks before checking unsaved work", async () => {
    const bookmark = "/studios/game/shorts";
    const { navigation, router, guards, ask, emitted, traverse } = setup(
      "/studios/game",
      "game",
      1,
      ({ pathname }) =>
        pathname === bookmark
          ? "/motion" + pathname
          : pathname === "/game/app/editor/id"
            ? "/studios/game/editor/id"
            : null,
    );
    guards.set("game", { message: "Unsaved" });
    ask.mockReturnValue(false);
    navigation.navigate("/game/app/editor/id");
    await settled();
    expect(router.navigate).toHaveBeenCalledWith("/studios/game/editor/id");
    expect(ask).not.toHaveBeenCalled();
    navigation.navigate(bookmark);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith("Unsaved"));
    const { decision, resume } = traverse(bookmark);
    expect(decision).toBe("hold");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(emitted).toEqual(["leaveRequested", "leaveRequested"]);
    expect(resume).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledOnce();
  });

  it("pushes into the mounted product and makes its router follow", async () => {
    const { navigation, router, history } = setup("/alpha", "alpha");
    navigation.navigate("/alpha/explore", { replace: true });
    await settled();
    expect(router.navigate).toHaveBeenCalledWith("/alpha/explore");
    expect(history.syncRouters).toHaveBeenCalledOnce();
  });

  it("tells the mounted product before it leaves, and honours a kept guard", async () => {
    const { navigation, router, guards, ask, emitted, unmount, afterProductLeave } = setup(
      "/alpha/editor",
      "alpha",
    );
    guards.set("alpha", { message: "Unsaved" });
    ask.mockReturnValue(false);
    navigation.navigate("/beta");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith("Unsaved"));
    expect(emitted).toEqual(["leaveRequested"]);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(afterProductLeave).not.toHaveBeenCalled();

    ask.mockReturnValue(true);
    navigation.navigate("/beta", { replace: true });
    await vi.waitFor(() =>
      expect(router.navigate).toHaveBeenCalledWith("/beta", { replace: true }),
    );
    expect(afterProductLeave).not.toHaveBeenCalled();
    unmount();
    await vi.waitFor(() => expect(afterProductLeave).toHaveBeenCalledOnce());
  });

  it("navigates directly from a shell page", async () => {
    const { navigation, router, emitted } = setup("/", null);
    navigation.navigate("/beta");
    await settled();
    expect(router.navigate).toHaveBeenCalledWith("/beta", { replace: false });
    expect(emitted).toEqual([]);
  });

  it("logs a router rejection and accepts the next navigation", async () => {
    const { navigation, router } = setup("/", null);
    const error = new Error("Router failed");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      router.navigate.mockRejectedValueOnce(error);
      navigation.navigate("/alpha");
      await settled();
      expect(log).toHaveBeenCalledWith("[od-shell] Shell navigation failed", error);

      navigation.navigate("/beta");
      await settled();
      expect(router.navigate).toHaveBeenLastCalledWith("/beta", { replace: false });
    } finally {
      log.mockRestore();
    }
  });

  it("passes traversals that stay inside the mounted product or start outside it", () => {
    expect(setup("/alpha/editor", "alpha").traverse("/alpha").decision).toBe("pass");
    expect(setup("/", null).traverse("/alpha").decision).toBe("pass");
  });

  it("holds both directions during a cross-product navigation, even after the URL changes", async () => {
    const { navigation, router, traverse } = setup("/alpha/editor", "alpha");
    const navigate = router.navigate.getMockImplementation()!;
    const finish = Promise.withResolvers<void>();
    router.navigate.mockImplementationOnce(async (to) => {
      await navigate(to);
      await finish.promise;
    });

    navigation.navigate("/beta");
    expect(traverse("/alpha", -1).decision).toBe("hold");
    await settled();
    expect(router.navigate).toHaveBeenCalledOnce();
    expect(traverse("/alpha/editor", -1).decision).toBe("hold");
    expect(traverse("/beta/settings", 1).decision).toBe("hold");
    finish.resolve();
    await settled();
  });

  it("holds a traversal out of the mounted product until it has unmounted", async () => {
    const { navigation, traverse, emitted, unmount } = setup("/alpha/editor", "alpha");
    const { decision, resume } = traverse("/beta");
    expect(decision).toBe("hold");
    await settled();
    expect(emitted).toEqual(["leaveRequested"]);
    expect(navigation.leaving()).toBe("alpha");
    expect(resume).not.toHaveBeenCalled();
    expect(traverse("/").decision).toBe("hold");

    unmount();
    await settled();
    expect(resume).toHaveBeenCalledOnce();
  });

  it("keeps the product's route empty until the route itself is gone", async () => {
    const { navigation, traverse, unmount, router } = setup("/alpha/editor", "alpha");
    const listener = vi.fn<() => void>();
    navigation.subscribe(listener);
    traverse("/beta");
    await settled();
    unmount();
    await settled();
    // The replayed traversal changes the URL before the shell's router renders the new route.
    await router.navigate("/beta");
    expect(navigation.leaving()).toBe("alpha");
    navigation.left("beta");
    expect(navigation.leaving()).toBe("alpha");
    navigation.left("alpha");
    expect(navigation.leaving()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("drops the traversal when the user stays", async () => {
    const { navigation, traverse, guards, ask } = setup("/alpha/editor", "alpha");
    guards.set("alpha", { message: "Unsaved" });
    ask.mockReturnValue(false);
    const { decision, resume } = traverse("/beta");
    expect(decision).toBe("hold");
    await vi.waitFor(() => expect(ask).toHaveBeenCalled());
    await settled();
    expect(resume).not.toHaveBeenCalled();
    expect(navigation.leaving()).toBeNull();
  });

  it("goes back in history when there is an entry, else to the fallback", async () => {
    const inside = setup("/", null);
    inside.navigation.back("/beta");
    expect(inside.goBack).toHaveBeenCalledOnce();

    const first = setup("/", null, 0);
    first.navigation.back("/beta");
    await settled();
    expect(first.goBack).not.toHaveBeenCalled();
    expect(first.router.navigate).toHaveBeenCalledWith("/beta", { replace: false });
  });
});

it.each(["pricing", "billing"])("replaces the old %s bookmark with Motion home", async (alias) => {
  const assign = vi.fn<Location["assign"]>();
  const replace = vi.fn<Location["replace"]>();
  vi.stubGlobal("location", { assign, replace });
  try {
    const mount = { ...motionMount, serviceBase: motionMount.servicePrefix, exitOrigin: ORIGIN };
    const suffix = "?x=1&x=a%20b#y";
    const bookmark = "/motion/" + alias + suffix;
    const { navigation, router } = setup(bookmark, null, 1, undefined, mount);
    navigation.navigate(bookmark, { replace: true });
    await settled();
    expect(replace).toHaveBeenCalledExactlyOnceWith(ORIGIN + "/motion" + suffix);
    expect(assign).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("honors a veto before leaving Motion and replaces a legacy alias without pushing shell history", async () => {
  const assign = vi.fn<Location["assign"]>();
  const replace = vi.fn<Location["replace"]>();
  vi.stubGlobal("location", { assign, replace });
  try {
    const mount = { ...motionMount, serviceBase: motionMount.servicePrefix, exitOrigin: ORIGIN };
    const { navigation, guards, ask, router } = setup(
      "/motion/editor/12",
      "motion",
      1,
      undefined,
      mount,
    );
    guards.set("motion", { message: "Unsaved" });
    ask.mockReturnValue(false);
    navigation.navigate("/settings");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(assign).not.toHaveBeenCalled();
    ask.mockReturnValue(true);
    navigation.navigate("/settings/subscription");
    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        ORIGIN + "/settings/subscription?returnTo=%2Fmotion%2Feditor%2F12",
      ),
    );
    guards.clear("motion");
    navigation.navigate("/motion/explore", { replace: true });
    await settled();
    expect(replace).toHaveBeenCalledWith(ORIGIN + "/explore?returnTo=%2Fmotion%2Feditor%2F12");
    expect(router.navigate).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([studioGame, studioMotion])(
  "resolves editor links from $studio chrome@1 with their source product",
  async (app) => {
    const assign = vi.fn<(href: string) => void>();
    vi.stubGlobal("location", { assign });
    const { navigation, router } = setup(
      app.home,
      app.studio,
      0,
      undefined,
      app === studioMotion ? app : undefined,
      app.studio,
    );
    const product = createProductBridge(app.studio, [
      chromeProvider({ ...navigation, setTitle() {}, setLeaveGuard() {} }),
    ]);
    try {
      const to = "/editor/12345678-abcd-4321-89ab-123456789abc?view=2#scene";
      expect(await product.bridge.invoke("chrome@1", "navigate", { to })).toMatchObject({
        ok: true,
      });
      await settled();
      expect(assign.mock.calls).toEqual(app === studioGame ? [["/studio" + to]] : []);
      expect(router.navigate.mock.calls).toEqual(
        app === studioMotion ? [[studioMotion.mountBase + to]] : [],
      );
    } finally {
      product.close();
      vi.unstubAllGlobals();
    }
  },
);
it("replaces external Game bookmarks and routes studio paths within the mount", async () => {
  const assign = vi.fn<Location["assign"]>();
  const replace = vi.fn<Location["replace"]>();
  vi.stubGlobal("location", { assign, replace });
  try {
    const { navigation, router } = setup(
      "/studios/game",
      "game",
      1,
      undefined,
      undefined,
      undefined,
      true,
    );
    for (const path of ["/studios/game/editor/abc", "/studios/game/explore"]) {
      navigation.navigate(path, { replace: true });
      await settled();
      expect(router.navigate).toHaveBeenCalledWith(path);
    }
    const bookmark = "/explore?from=game#recent";
    navigation.navigate(bookmark, { replace: true });
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(bookmark));
    expect(assign).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
