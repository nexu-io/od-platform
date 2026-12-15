// @vitest-environment happy-dom
import { createGameSession } from "../session/game-oidc.ts";
import { setup as accountSetup, stubService } from "../session/session.fixture.ts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { expect, it, vi } from "vitest";
import type { ProductModule } from "@opendesignai/contracts";
import { installHistoryCoordinator } from "../routing/history.ts";
import { createNavigation } from "../routing/navigation.ts";
import { createShell } from "../shell.ts";
import { ShellContext } from "./context.ts";
import { createShellRouter } from "./routes.tsx";

let version = 0;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function setup(gameSession?: ReturnType<typeof createGameSession>) {
  const first = gameSession ? "game" : "alpha";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const fontLoad = vi.fn<() => Promise<unknown>>(() => new Promise(() => {}));
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { check: () => false, load: fontLoad },
  });
  window.history.replaceState(null, "", gameSession ? "/studios/game" : "/alpha/explore");
  const history = installHistoryCoordinator();
  const unmount = vi.fn<() => void>();
  const mount = vi.fn<ProductModule["mount"]>((element) => {
    element.innerHTML =
      '<header><div data-od-header-slot="brand"></div><div data-od-header-slot="actions"></div></header><main>Explore</main>';
    const main = element.querySelector("main")!;
    Object.defineProperties(main, {
      scrollHeight: { value: 2000 },
      clientHeight: { value: 600 },
    });
    return {
      unmount() {
        element.replaceChildren();
        unmount();
      },
    };
  });
  const load = vi.fn<() => Promise<ProductModule>>(async () => ({ mount }));
  const shell = createShell({
    registry: { products: [{ name: first }, { name: "beta" }] },
    loaders: [
      {
        sourceFor: ({ name }) => ({
          kind: "package",
          version: String(++version),
          providesHeader: true,
          manifest: {
            specVersion: "1",
            name,
            title: name,
            version: "1.0.0",
            od: {
              kind: "product",
              capabilities: [],
              app: { mount: { version: "1", expose: "./App" } },
            },
          },
          load,
        }),
      },
    ],
    history,
    languages: ["en"],
    ask: () => false,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  if (gameSession) shell.gameSession = gameSession;
  const router = createShellRouter(shell);
  shell.navigation = createNavigation({
    router,
    history,
    sessions: shell.sessions,
    guards: shell.guards,
    products: [first, "beta"],
    goBack: () => window.history.back(),
  });
  const container = document.createElement("div");
  document.body.append(container);
  let root = createRoot(container);
  const cold = () => container.querySelector("[data-od-header-startup]") !== null;
  const preparing = () => container.querySelector("[data-od-preparing]") !== null;
  const render = () =>
    act(async () =>
      root.render(
        <ShellContext value={shell}>
          <RouterProvider router={router} />
        </ShellContext>,
      ),
    );
  await render();
  const reloadFrame = async () => {
    await act(() => root.unmount());
    root = createRoot(container);
    await render();
  };
  const leave = async () => {
    await act(async () => shell.navigation.navigate("/settings"));
    expect(container.querySelector("[data-od-product]")).toBeNull();
  };
  const back = async () => {
    await act(async () => shell.navigation.back("/alpha/explore"));
    await advance(50);
    expect(history.href()).toBe("/alpha/explore");
  };
  const dispose = async () => {
    await act(() => root.unmount());
    router.dispose();
    history.dispose();
    container.remove();
    window.history.replaceState(null, "", "/");
    Reflect.deleteProperty(document, "fonts");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
  return {
    mount,
    load,
    unmount,
    fontLoad,
    cold,
    preparing,
    leave,
    back,
    advance,
    dispose,
    container,
    router,
    reloadFrame,
    shell,
  };
}

it.each([0, 720])(
  "presents a saved entry at scroll %i without the cold screen or repeated font gate and keeps new entries cold",
  async (top) => {
    const fixture = await setup();
    try {
      expect(fixture.cold()).toBe(true);
      expect(fixture.preparing()).toBe(true);
      await fixture.advance(1100);
      expect(fixture.cold()).toBe(true);
      await fixture.advance(200);
      expect(fixture.preparing()).toBe(false);
      expect(fixture.fontLoad).toHaveBeenCalled();

      await act(() => {
        fixture.container.querySelector("main")!.scrollTop = top;
      });
      await fixture.leave();
      expect(fixture.unmount).toHaveBeenCalledOnce();
      fixture.fontLoad.mockClear();
      await fixture.back();
      expect(fixture.cold()).toBe(false);
      expect(fixture.preparing()).toBe(false);
      expect(fixture.fontLoad).not.toHaveBeenCalled();
      expect(fixture.load).toHaveBeenCalledOnce();
      expect(fixture.mount).toHaveBeenCalledTimes(2);
      expect(fixture.container.querySelector("main")!.scrollTop).toBe(top);

      await fixture.reloadFrame();
      expect(fixture.cold()).toBe(true);
      expect(fixture.fontLoad).toHaveBeenCalled();
      await fixture.advance(1300);
      fixture.fontLoad.mockClear();

      await fixture.leave();
      await act(async () => fixture.router.navigate("/alpha/explore"));
      expect(fixture.cold()).toBe(true);
      expect(fixture.preparing()).toBe(true);
      expect(fixture.fontLoad).toHaveBeenCalled();
    } finally {
      await fixture.dispose();
    }
  },
);

it("does not mark an entry warm if the product was left before presentation", async () => {
  const fixture = await setup();
  try {
    expect(fixture.preparing()).toBe(true);
    await fixture.leave();
    fixture.fontLoad.mockClear();
    await fixture.back();
    expect(fixture.cold()).toBe(true);
    expect(fixture.preparing()).toBe(true);
    expect(fixture.fontLoad).toHaveBeenCalled();
  } finally {
    await fixture.dispose();
  }
});

it.each(["failure", "timeout"] as const)(
  "keeps the cold screen absent and hands back shell navigation on warm mount %s",
  async (kind) => {
    const fixture = await setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<ProductModule["mount"]>>>();
    try {
      await fixture.advance(1300);
      await fixture.leave();
      fixture.mount.mockReturnValueOnce(pending.promise);
      await fixture.back();
      expect(fixture.preparing()).toBe(true);
      expect(fixture.cold()).toBe(false);

      if (kind === "failure") {
        await act(async () => pending.reject(new Error("Fixture mount failed")));
      } else {
        await fixture.advance(10_000);
      }
      expect(fixture.preparing()).toBe(false);
      expect(fixture.cold()).toBe(false);
      expect(fixture.container.querySelector('[data-od-notice="mount"]')).not.toBeNull();
      expect(fixture.container.querySelector(".od-frame__header")).not.toBeNull();
    } finally {
      pending.resolve({ unmount() {} });
      await fixture.dispose();
    }
  },
);

it("waits for warm header and content without displaying the cold startup", async () => {
  const fixture = await setup();
  try {
    await fixture.advance(1300);
    await fixture.leave();
    fixture.mount.mockImplementationOnce((element) => {
      element.innerHTML = "<main></main>";
      return { unmount: () => element.replaceChildren() };
    });
    await fixture.back();
    expect(fixture.preparing()).toBe(true);
    expect(fixture.cold()).toBe(false);
    await act(async () => {
      fixture.container
        .querySelector("[data-od-product]")!
        .insertAdjacentHTML(
          "afterbegin",
          '<header><div data-od-header-slot="brand"></div><div data-od-header-slot="actions"></div></header>',
        );
    });
    await fixture.advance(100);
    expect(fixture.preparing()).toBe(true);
    expect(fixture.cold()).toBe(false);
    await act(async () => {
      fixture.container.querySelector("[data-od-product] main")!.textContent = "Explore";
    });
    await fixture.advance(100);
    expect(fixture.preparing()).toBe(false);
    expect(fixture.cold()).toBe(false);
  } finally {
    await fixture.dispose();
  }
});

it("isolates entry warmth across products and restores from traversal", async () => {
  const fixture = await setup();
  try {
    await fixture.advance(1300);
    await act(async () => fixture.shell.navigation.navigate("/beta/explore"));
    expect(fixture.cold()).toBe(true);
    expect(fixture.preparing()).toBe(true);
    await fixture.advance(1300);
    const capture = vi.spyOn(fixture.shell.sessions, "captureScroll");
    fixture.shell.guards.set("beta", { message: "Unsaved" });
    await act(async () => window.history.back());
    await fixture.advance(5000);
    expect(capture).not.toHaveBeenCalled();
    expect(fixture.container.querySelector('[data-od-product="beta"]')).not.toBeNull();
    fixture.shell.guards.clear("beta");
    await fixture.back();
    expect(fixture.cold()).toBe(false);
    expect(fixture.preparing()).toBe(false);
    expect(fixture.container.querySelector('[data-od-product="alpha"]')).not.toBeNull();
    await act(async () => window.history.forward());
    await fixture.advance(100);
    expect(fixture.cold()).toBe(false);
    expect(fixture.preparing()).toBe(false);
    expect(fixture.container.querySelector('[data-od-product="beta"]')).not.toBeNull();
  } finally {
    await fixture.dispose();
  }
});

it("remembers presentation even if a product has temporarily removed its scroll target", async () => {
  const fixture = await setup();
  try {
    await fixture.advance(1300);
    await act(async () => fixture.container.querySelector("[data-od-product] main")!.remove());
    await fixture.advance(50);
    await fixture.leave();
    await fixture.back();
    expect(fixture.cold()).toBe(false);
    expect(fixture.preparing()).toBe(false);
  } finally {
    await fixture.dispose();
  }
});

it("unmounts Game during owner changes and never mounts it over failed revocation", async () => {
  const service = stubService();
  const { session } = accountSetup();
  const account = await session.getAccount();
  const gate = createGameSession(session, vi.fn<() => void>());
  let logout = 503;
  service.request.mockImplementation(async (input) =>
    Response.json({}, { status: input === "/auth/game/logout" ? logout : 200 }),
  );
  const view = await setup(gate);
  try {
    expect(view.mount).toHaveBeenCalledOnce();
    await act(async () => gate.changed({ ...account, user: { id: "next" } }));
    expect(view.unmount).toHaveBeenCalledOnce();
    expect(gate.snapshot()).toBe("unavailable");
    expect(view.mount).toHaveBeenCalledOnce();
    logout = 200;
    await act(async () => gate.refresh());
    expect(view.mount).toHaveBeenCalledTimes(2);
  } finally {
    await view.dispose();
  }
});
