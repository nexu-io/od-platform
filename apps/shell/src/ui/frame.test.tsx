// @vitest-environment happy-dom
import { studioGame, studioMotion, studioLinks } from "../../../../registry/studio.ts";
import { ogsdApi } from "../../../../registry/ogsd-game.ts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ShellLink } from "./ShellLink.tsx";
import { RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRef } from "@opendesignai/contracts";
import { installHistoryCoordinator } from "../routing/history.ts";
import { browserStorage } from "../storage/persistence.ts";
import { signedInPayload } from "../session/session-browser.fixture.ts";
import type { ShellRegistry } from "../registry.ts";
import { createShell } from "../shell.ts";
import { createShellRouter } from "./routes.tsx";
import { ShellContext } from "./context.ts";
import { createLeavePrompt, LeaveDialog } from "./LeaveDialog.tsx";

vi.mock("./ProductRoute.tsx", () => ({
  ProductRoute: ({ product }: { product: { name: string } }) => {
    if (product.name === "broken") throw new Error("test render failure");
    return <h1>Product</h1>;
  },
}));

function setup(path: string, registry?: ShellRegistry) {
  window.history.replaceState(null, "", path);
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry: registry ?? { products: [{ name: "alpha" }, { name: "broken" }] },
    loaders: [],
    history,
    languages: ["en"],
    ask: () => false,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  const router = createShellRouter(shell);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (onError?: (error: unknown) => void) =>
    act(() =>
      root.render(
        <ShellContext value={shell}>
          <RouterProvider router={router} {...(onError && { onError })} />
        </ShellContext>,
      ),
    );
  const dispose = async () => {
    await act(() => root.unmount());
    router.dispose();
    history.dispose();
    container.remove();
    window.history.replaceState(null, "", "/");
  };
  return { container, shell, render, router, dispose };
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

describe("the leave dialog", () => {
  it("settles the leave prompt when the dialog closes without cancel", async () => {
    const prompt = createLeavePrompt();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const pending = prompt.ask("Unsaved changes");
      await act(() => root.render(<LeaveDialog prompt={prompt} />));
      const dialog = container.querySelector("dialog")!;
      expect(dialog.open).toBe(true);

      await act(() => dialog.close());

      await expect(Promise.race([pending, Promise.resolve("pending")])).resolves.toBe(false);
      expect(prompt.getSnapshot()).toBeNull();
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });

  it("settles the previous leave prompt when a new one takes its place", async () => {
    const prompt = createLeavePrompt();
    const previous = prompt.ask("First request");
    const next = prompt.ask("Second request");

    await expect(Promise.race([previous, Promise.resolve("pending")])).resolves.toBe(false);
    expect(prompt.getSnapshot()?.message).toBe("Second request");
    prompt.answer(true);
    await expect(next).resolves.toBe(true);
  });
});

describe("the shell frame", () => {
  it("handles a thrown product route with its errorElement and keeps the frame usable", async () => {
    const { container, shell, render, router, dispose } = setup("/broken");
    const onError = vi.fn<(error: unknown) => void>();
    try {
      await render(onError);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "test render failure" }),
        expect.any(Object),
      );
      expect(container.querySelector("[data-testid=route-error] h1")?.textContent).toBe(
        "This page could not be opened",
      );
      await act(async () => {
        await shell.i18n.setLocale({ locale: "de" });
        await shell.i18n.loadMessages();
      });
      expect(container.querySelector("[data-testid=route-error] h1")?.textContent).toBe(
        "Diese Seite konnte nicht geöffnet werden",
      );
      expect(container.querySelector("header")).not.toBeNull();
      await act(() => router.navigate("/alpha"));
      expect(container.querySelector("[data-testid=route-error]")).toBeNull();
      expect(container.querySelector('[role="main"] h1')?.textContent).toBe("Product");
    } finally {
      await act(() => shell.i18n.setLocale({ locale: "en" }));
      await dispose();
    }
  });

  it("shows active project updates for the mounted product in the breadcrumb", async () => {
    const { container, shell, render, dispose } = setup("/alpha");
    const update = (project: ProjectRef) => act(() => shell.projects.setActive("alpha", project));
    const current = () =>
      container.querySelector('nav[aria-label="Breadcrumb"] [aria-current=page]')?.textContent;
    let unregister: (() => void) | undefined;
    try {
      await render();
      expect(current()).toBe("alpha");
      await update({ id: "p_1", title: "Storyboard" });
      expect(current()).toBe("alpha");
      await act(() => {
        unregister = shell.sessions.register("alpha", {
          emit: () => 0,
          disposed: Promise.resolve(),
        });
      });
      expect(current()).toBe("Storyboard");
      await update({ id: "p_2" });
      expect(current()).toBe("p_2");
      await update({ id: "p_3", title: "  " });
      expect(current()).toBe("p_3");
      await act(() => shell.projects.clear("alpha"));
      expect(current()).toBe("alpha");
      await update({ id: "p_4", title: "Draft" });
      expect(current()).toBe("Draft");
      await act(() => unregister?.());
      expect(current()).toBe("alpha");
    } finally {
      await dispose();
      unregister?.();
    }
  });
});

const subscription = "/settings/subscription";
const gameSettings: ShellRegistry = {
  products: [{ name: "game" }],
  services: { product: ogsdApi, auth: "/auth" },
  links: { pricing: subscription },
  ogsdGame: true,
};

it.each([true, false, undefined])(
  "offers guest Pricing only on paired Game pages (%s)",
  async (pairedGame) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(null, { status: 401 })),
    );
    const { shell, container, render, dispose } = setup("/studios/game", {
      ...gameSettings,
      ...(pairedGame !== undefined && { pairedGame }),
    });
    shell.storage.set("auth.silent-opt-out", "1");
    try {
      await shell.billing.getSummary();
      await render();
      const header = container.querySelector("header")!;
      expect(header.textContent?.includes("Pricing")).toBe(pairedGame === true);
      expect(header.textContent).not.toContain("Free plan");
      expect(shell.billing.game?.snapshot().upgradeHandoffEnabled).toBe(false);
    } finally {
      shell.storage.remove("auth.silent-opt-out");
      await dispose();
    }
  },
);

it.each([
  { pairedGame: true, enabled: true, show: true },
  { pairedGame: false, enabled: true, show: false },
  { pairedGame: true, enabled: false, show: false },
  { pairedGame: true, enabled: undefined, show: false },
])(
  "renders verified Game billing and gates checkout for %j",
  async ({ pairedGame, enabled, show }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        Response.json(
          String(input).endsWith("/account/billing")
            ? { billing: { plan: "free", balanceUsd: "0" }, upgradeHandoffEnabled: enabled }
            : signedInPayload({ upgradeHandoffEnabled: false }),
        ),
      ),
    );
    const { shell, container, render, dispose } = setup("/studios/game", {
      ...gameSettings,
      pairedGame,
    });
    try {
      await shell.billing.getSummary();
      await render();
      const header = container.querySelector("header")!;
      expect(header.textContent).toContain("Free plan");
      expect(header.textContent).toContain("$0.00");
      expect(header.textContent?.includes("Pricing")).toBe(show);
      expect(shell.billing.game?.snapshot().upgradeHandoffEnabled).toBe(show);
      expect(
        await act(async () => shell.billing.openUpgrade({ mode: "upgrade", hookId: "game" })),
      ).toMatchObject({ data: { opened: show } });
    } finally {
      await dispose();
    }
  },
);

it.each([200, 401, 403, 503])(
  "only offers a blocked-tab fallback after verified billing (%s)",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        if (String(input).includes("/account/summary")) return Response.json(signedInPayload());
        if (String(input).includes("refresh=true") && status !== 200)
          return new Response(null, { status });
        return Response.json({
          billing: { plan: "plus", balanceUsd: "9" },
          upgradeHandoffEnabled: true,
        });
      }),
    );
    vi.spyOn(window, "open").mockReturnValue(null);
    const { shell, container, render, dispose } = setup("/studios/game", gameSettings);
    try {
      await shell.billing.getSummary();
      await render();
      const header = container.querySelector("header")!;
      const navigate = vi.spyOn(shell.navigation, "navigate").mockImplementation(() => {});
      const button = [...header.querySelectorAll("button")].find(
        (b) => b.textContent === "Pricing",
      );
      expect(button).toBeDefined();
      await act(async () => button!.click());
      expect(navigate).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
      expect(navigate.mock.calls[0]?.[0]).toBe(status === 200 ? subscription : undefined);
      if (status === 200) {
        await act(() => shell.billing.getSummary());
      }
      expect(header.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not open billing.",
      );
      expect(header.querySelector('[role="alert"] a')?.getAttribute("href")).toBe(
        status === 200 ? subscription : undefined,
      );
      expect(header.textContent?.includes("$9.00")).toBe(status === 200);
      expect(header.textContent?.includes("Pricing")).toBe(status === 200);
      await act(() => shell.session.signOut());
      expect(shell.session.snapshot().account.state).toBe("signed-out");
      expect(header.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await dispose();
    }
  },
);

it.each([true, false, undefined])(
  "uses the fixed Test session billing after Game OIDC verification (handoff %s)",
  async (enabled) => {
    vi.stubGlobal("location", new URL("https://apps-test.powerformer.net/studios/game"));
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        Response.json(
          signedInPayload({
            billing: { plan: "free", balanceUsd: "3.50" },
            upgradeHandoffEnabled: enabled,
          }),
        ),
      ),
    );
    const { shell, container, render, dispose } = setup("/studios/game", {
      products: gameSettings.products,
      gameTestOidc: true,
      services: { product: "/product-service", auth: "/auth" },
      links: { pricing: "https://pricing.example.test/pricing/" },
    });
    try {
      await shell.session.getAccount();
      await render();
      expect(shell.gameSession?.snapshot()).toBe("ready");
      const header = container.querySelector("header")!;
      expect(header.textContent).toContain("$3.50");
      expect(header.textContent?.includes("Pricing")).toBe(enabled === true);
    } finally {
      await dispose();
    }
  },
);

it("keeps ordinary Game pricing independent from mounted billing", async () => {
  const { shell, container, render, dispose } = setup("/studios/game", {
    products: gameSettings.products,
    links: { pricing: "https://pricing.example.test/pricing/" },
  });
  try {
    await render();
    expect(shell.billing.game).toBeUndefined();
    const link = container.querySelector('header a[target="_blank"]');
    expect(link?.textContent).toBe("Pricing");
    expect(link?.getAttribute("href")).toMatch(/^https:\/\/pricing\.example\.test\/pricing\//u);
  } finally {
    await dispose();
  }
});

it("revalidates Game on focus without forcing billing, preserves transient failures and handles expiry", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(signedInPayload()))
    .mockResolvedValueOnce(
      Response.json({ billing: { plan: "free", balanceUsd: "7" }, upgradeHandoffEnabled: true }),
    );
  vi.stubGlobal("fetch", send);
  const { shell, container, render, dispose } = setup("/studios/game", gameSettings);
  try {
    await shell.billing.getSummary();
    await render();
    const header = container.querySelector("header")!;
    const focus = async (elapsed: number, response: Response, billing?: Response) => {
      now += elapsed;
      send.mockClear().mockResolvedValueOnce(response);
      if (billing) send.mockResolvedValueOnce(billing);
      await act(async () => shell.billing.focus());
      const urls = [ogsdApi + "/account/summary"];
      if (billing) urls.push(ogsdApi + "/account/billing");
      expect(send.mock.calls.map(([url]) => String(url))).toEqual(urls);
    };
    await focus(300, Response.json(signedInPayload()));
    await focus(300, Response.json(signedInPayload()));
    await focus(60_000, new Response(null, { status: 503 }));
    expect(shell.session.snapshot().account.state).toBe("signed-in");
    expect(header.textContent).toContain("$7.00");
    await focus(300, Response.json(signedInPayload()), new Response(null, { status: 503 }));
    expect(header.textContent).toContain("$7.00");
    await focus(
      60_000,
      Response.json(signedInPayload()),
      Response.json({
        billing: { plan: "free", balanceUsd: "5" },
        upgradeHandoffEnabled: true,
      }),
    );
    expect(header.textContent).toContain("$5.00");
    await focus(300, new Response(null, { status: 401 }));
    expect(shell.session.snapshot().account.state).toBe("reauth-required");
    expect(header.textContent).not.toContain("$5.00");
    expect(header.textContent).toContain("Your session has expired.");
  } finally {
    await dispose();
  }
});

it("unmounts Studio Game on cloud logout and retries a partial logout with the existing notice", async () => {
  const bus = new EventTarget();
  vi.stubGlobal(
    "BroadcastChannel",
    class extends EventTarget {
      constructor(name: string) {
        super();
        if (name === "od:session")
          bus.addEventListener("message", () =>
            this.dispatchEvent(
              new MessageEvent("message", {
                data: { type: "od-session-changed", source: "cloud", reason: "logout" },
              }),
            ),
          );
      }
      close() {}
    },
  );
  let active = true;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/session"))
        return Response.json({ state: active ? "matched" : "motion_signed_out" });
      if (String(input).endsWith("/logout")) return Response.json({ ok: !active });
      return active ? Response.json(signedInPayload()) : new Response(null, { status: 401 });
    }),
  );
  const { shell, render, container, dispose } = setup(studioGame.home, {
    products: [{ name: studioGame.studio }],
    studio: studioGame.studio,
    services: studioGame.services,
    ogsdGame: true,
    pairedGame: false,
  });
  try {
    shell.session.start();
    await shell.session.getAccount();
    await render();
    expect(container.querySelector("h1")?.textContent).toBe("Product");
    await act(() => shell.session.signOut());
    expect(container.querySelector("h1")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not sign out. Please try again.",
    );
    active = false;
    await act(async () => {
      bus.dispatchEvent(new Event("message"));
      await shell.session.getAccount();
    });
    expect(container.querySelector("h1")).toBeNull();
    expect(container.querySelector("button")?.textContent).toBe("Sign out");
    await act(() => shell.session.signOut());
    expect(container.querySelector("button")?.textContent).toBe("Sign in");
  } finally {
    shell.session.dispose();
    await dispose();
  }
});

it("uses the shared editor dispatcher for a Game link opened in a new tab", async () => {
  const { shell, dispose } = setup(studioGame.home, {
    studio: studioGame.studio,
    products: [{ name: studioGame.studio }],
    ogsdGame: true,
    pairedGame: false,
  });
  try {
    const href = "/editor/12345678-abcd-4321-89ab-123456789abc?clip=2#scene";
    const link = renderToStaticMarkup(
      <ShellContext value={shell}>
        <ShellLink to={href}>Editor</ShellLink>
      </ShellContext>,
    );
    expect(link).toContain('href="/studio' + href + '"');
  } finally {
    await dispose();
  }
});

it.each([
  "motion_signed_out",
  "game_signed_out",
  "unavailable",
  "account_mismatch",
  "workspace_mismatch",
])("checks Studio Motion guest access on product navigation with %s", async (state) => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => Response.json({ state })),
  );
  const { shell, render, container, dispose } = setup(studioMotion.home, {
    products: [{ name: studioMotion.studio }],
    studio: studioMotion.studio,
    services: studioMotion.services,
    mount: studioMotion,
  });
  try {
    browserStorage("local").setItem("od.shell.v1.auth.silent-opt-out", "1");
    await shell.session.getAccount();
    await render();
    const product = () => container.querySelector("h1");
    expect(product()?.textContent).toBe(state === "motion_signed_out" ? "Product" : undefined);
    if (state !== "motion_signed_out") return;
    const home = product();
    for (const suffix of [
      "?templates=1",
      "/?templates=1&collection=popular",
      "?templates=1&view=creators",
      "?templates=1&template=motion-storyboard",
    ]) {
      await act(() => history.pushState(null, "", studioMotion.mountBase + suffix));
      expect(product()).toBe(home);
    }
    for (const suffix of [
      "/editor/p1",
      "/assets/private",
      "?project=42",
      "#project/42",
      "?session=42",
      "?template=t",
      "?page=editor",
      "?templates=0",
      "?templates=1&templates=1",
      "/assets?templates=1",
      "?templates=1&template=t&template=u",
      "?templates=1&template=x%2Fy",
      "?templates=1&template=t&project=p1",
      "?templates=1&project=p1",
      "?templates=1#project/p1",
      "?templates=1&session=s1",
      "?templates=1&page=editor",
      "?templates=1&authorizeReturnTo=x",
      "?embed=1",
      "?hostChrome=1",
      "?authorizeReturnTo=x",
    ]) {
      await act(() => history.pushState(null, "", studioMotion.mountBase + suffix));
      expect(product()).toBeNull();
      expect(container.textContent).toContain("Sign in to continue");
      await act(() => history.replaceState(null, "", studioMotion.mountBase + "/assets/"));
      expect(product()?.textContent).toBe("Product");
    }
  } finally {
    browserStorage("local").removeItem("od.shell.v1.auth.silent-opt-out");
    shell.session.dispose();
    await dispose();
  }
});

it("renders a direct pricing link for Studio Game guests", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response(null, { status: 401 })),
  );
  const { shell, render, container, dispose } = setup(studioGame.home, {
    products: [{ name: studioGame.studio }],
    studio: studioGame.studio,
    services: studioGame.services,
    ogsdGame: true,
    pairedGame: false,
    links: studioLinks(undefined, studioGame.studio),
  });
  try {
    browserStorage("local").setItem("od.shell.v1.auth.silent-opt-out", "1");
    await shell.session.getAccount();
    await render();
    const link = container.querySelector<HTMLAnchorElement>('a[href*="/pricing/"]');
    expect(link?.textContent).toBe("Pricing");
    expect(link?.target).toBe("_blank");
    expect(new URL(link!.href).pathname).toBe("/pricing/");
  } finally {
    shell.session.dispose();
    await dispose();
  }
});
