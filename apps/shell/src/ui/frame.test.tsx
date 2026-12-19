// @vitest-environment happy-dom
import { ogsdApi } from "../../../../registry/ogsd-game.ts";
import { browserStorage } from "../storage/persistence.ts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRef } from "@opendesignai/contracts";
import { installHistoryCoordinator } from "../routing/history.ts";
import { signedInPayload } from "../session/session-browser.fixture.ts";
import { productionGameShell, productionOrigin } from "../../../../registry/production-site.ts";
import { parsePublicRegistry, type ShellRegistry } from "../registry.ts";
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
  "offers guest Pricing only on paired pages without a forwarding link (%s)",
  async (pairedGame) => {
    const registry =
      pairedGame === undefined ? gameSettings : gameRegistry(pairedGame ? "111" : "001");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(null, { status: 401 })),
    );
    const { shell, container, render, dispose } = setup("/studios/game", registry);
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
    const registry = gameRegistry(pairedGame ? "111" : "001");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        Response.json(
          String(input).endsWith("/account/billing")
            ? { billing: { plan: "free", balanceUsd: "0" }, upgradeHandoffEnabled: enabled }
            : signedInPayload({
                ...(pairedGame && { upgradeHandoffEnabled: false }),
                activeWorkspace: {
                  id: "local",
                  name: "Team",
                  role: "owner",
                  externalWorkspaceId: "workspace",
                },
              }),
        ),
      ),
    );
    const { shell, container, render, dispose } = setup("/studios/game", registry);
    try {
      await shell.billing.getSummary();
      await render();
      const header = container.querySelector("header")!;
      expect(header.textContent).toContain("Free plan");
      expect(header.textContent).toContain("$0.00");
      expect(header.textContent?.includes("Pricing")).toBe(show);
      expect(header.querySelector('a[href*="/auth/upgrade-handoff"]')).toBeNull();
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

function gameRegistry(mode: "001" | "101" | "111") {
  const original = location;
  vi.stubGlobal("location", new URL("/studios/game", productionOrigin));
  const registry = parsePublicRegistry({
    ...gameSettings,
    shellAssetPrefix: productionGameShell,
    links: {
      pricing: subscription,
      billingConsole: subscription,
      ...(mode === "101" && { gamePricing: "/pricing" }),
    },
    pairedGame: mode === "111",
  });
  vi.stubGlobal("location", original);
  expect(registry).toBeDefined();
  return registry!;
}

const active = "2026-12-10T17:00:00+08:00";
const ended = "2027-01-02T00:00:00+08:00";

it.each([
  ["guest", active, "en", "Pricing", "Pricing · Year-End up to 60% off"],
  ["free", active, "en", "Upgrade", "Upgrade · Year-End up to 60% off"],
  ["go", active, "en", "Upgrade", "Upgrade · Year-End up to 60% off"],
  ["plus", active, "en", "Upgrade", "Upgrade · Year-End up to 60% off"],
  ["pro", active, "en", "Upgrade", "Upgrade · Year-End up to 60% off"],
  ["go_max-annual", active, "en", "Upgrade", "Upgrade to Ultra · Up to 60% Off"],
  ["ultra", active, "en", "Pricing", "Pricing"],
  ["billing unavailable", active, "en", "Upgrade", "Upgrade · Year-End up to 60% off"],
  ["max", active, "zh-CN", "升级", "升级 Ultra · 年终低至 4 折"],
  ["go-ultra_yearly", active, "zh-CN", "定价", "定价"],
  ["guest", active, "zh-CN", "定价", "定价 · 年终特惠低至 4 折"],
  ["free", ended, "zh-CN", "定价", "定价"],
  ["max", ended, "en", "Pricing", "Pricing"],
  ["guest", "2026-12-10T16:59:59+08:00", "en", "Pricing", "Pricing"],
] as const)(
  "opens standalone Game Pricing in the current tab for %s at %s in %s",
  async (mode, at, locale, label, aria) => {
    const guest = mode === "guest";
    const registry = gameRegistry("101");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(at));
    const send = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("/account/billing"))
        return mode === "billing unavailable"
          ? new Response(null, { status: 503 })
          : Response.json({
              billing: { plan: mode, balanceUsd: "8" },
              upgradeHandoffEnabled: false,
            });
      if (guest) return new Response(null, { status: 401 });
      return Response.json(
        signedInPayload({
          activeWorkspace: {
            id: "local",
            name: "Studio",
            role: "owner",
            externalWorkspaceId: "external",
          },
        }),
      );
    });
    vi.stubGlobal("fetch", send);
    const { shell, container, render, dispose } = setup(
      "/studios/game?game=demo&token=drop",
      registry,
    );
    const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    shell.storage.set("auth.silent-opt-out", "1");
    try {
      await shell.i18n.setLocale({ locale });
      await shell.i18n.loadMessages();
      await shell.billing.getSummary();
      await render();
      const header = container.querySelector("header")!;
      const link = header.querySelector<HTMLAnchorElement>('a[href*="/auth/upgrade-handoff"]');
      expect(link?.getAttribute("aria-label")).toBe(aria);
      expect(link?.textContent).toBe(label + (aria === label ? "" : "-60%"));
      expect(link!.target).toBe("");
      const entry = new URL(link!.href).searchParams.get("od_entry_id");
      expect(entry).toMatch(/^opengame-[a-f0-9-]{36}$/u);
      expect(header.textContent?.includes("$8.00")).toBe(!guest && mode !== "billing unavailable");
      expect(send.mock.calls.map(([url]) => url)).toEqual([
        ogsdApi + "/account/summary",
        ...(guest ? [] : [ogsdApi + "/account/billing"]),
      ]);
      await act(async () => link!.click());
      await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
      expect(open).not.toHaveBeenCalled();
      const target = new URL(String(assign.mock.calls[0]![0]), location.origin);
      expect(target.origin + target.pathname).toBe(location.origin + "/auth/upgrade-handoff");
      expect(Object.fromEntries(target.searchParams)).toMatchObject({
        targetPath: { "zh-CN": "/zh/pricing", en: "/pricing" }[locale],
        od_placement_id: "gui__studio__header__all",
        od_entry_id: entry,
        od_origin: "opengame",
        studioReturnPage: "/studios/game?game=demo",
        od_entry_source: "header_pricing",
      });
      expect(target.searchParams.get("od_campaign_id")).toBe(
        at === active ? "year_end_2026" : null,
      );
      expect(target.searchParams.has("utm_source")).toBe(false);
      expect(target.searchParams.has("utm_medium")).toBe(false);
      expect(target.searchParams.has("token")).toBe(false);
      expect(target.searchParams.get("requireAuth")).toBe(guest ? null : "1");
      expect(target.searchParams.get("expectedAppUserId")).toBe(guest ? null : "app-user-1");
      expect(target.searchParams.get("expectedExternalWorkspaceId")).toBe(
        guest ? null : "external",
      );
    } finally {
      vi.useRealTimers();
      await act(async () => shell.i18n.setLocale({ locale: "en" }));
      shell.storage.remove("auth.silent-opt-out");
      assign.mockRestore();
      open.mockRestore();
      await dispose();
    }
  },
);

it.each(["account_mismatch", "workspace_mismatch"])(
  "hides the paired Game plan and Pricing when billing returns %s",
  async (code) => {
    const registry = gameRegistry("111");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        String(input).includes("/account/billing")
          ? Response.json({ code }, { status: 403 })
          : Response.json(signedInPayload()),
      ),
    );
    const { shell, container, render, dispose } = setup("/studios/game", registry);
    try {
      await shell.billing.getSummary();
      await render();
      expect(container.querySelector("header")!.textContent).not.toMatch(/Pricing|Free plan|\$/u);
      expect(shell.billing.game?.snapshot().billing.available).toBe(false);
    } finally {
      await dispose();
    }
  },
);

it("opens paired Game Pricing in the reserved tab only after a fresh billing check", async () => {
  const send = vi.fn<typeof fetch>(async (input) =>
    String(input).includes("/account/billing")
      ? Response.json({ billing: { plan: "team", balanceUsd: "12" }, upgradeHandoffEnabled: true })
      : Response.json(
          signedInPayload({
            activeWorkspace: {
              id: "local",
              name: "Studio",
              role: "owner",
              externalWorkspaceId: "external",
            },
          }),
        ),
  );
  const registry = gameRegistry("111");
  vi.stubGlobal("fetch", send);
  const { shell, container, render, dispose } = setup("/studios/game", registry);
  const tab = document.implementation.createHTMLDocument();
  const link = tab.createElement("a");
  const click = vi.spyOn(link, "click").mockImplementation(() => {});
  const open = vi.spyOn(window, "open").mockReturnValue({
    closed: false,
    document: { createElement: () => link, body: tab.body },
  } as unknown as Window);
  try {
    await shell.billing.getSummary();
    await render();
    const header = container.querySelector("header")!;
    expect(header.textContent).toContain("$12.00");
    const button = [...header.querySelectorAll("button")].find(
      (item) => item.textContent === "Pricing",
    );
    await act(async () => button!.click());
    expect(open).toHaveBeenCalledWith("about:blank", "_blank");
    expect(send.mock.calls.at(-1)?.[0]).toBe(ogsdApi + "/account/billing?refresh=true");
    expect(click).toHaveBeenCalledOnce();
    const target = new URL(link.href);
    expect(target.origin + target.pathname).toBe(location.origin + "/auth/upgrade-handoff");
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      targetPath: "/pricing",
      requireAuth: "1",
      expectedAppUserId: "app-user-1",
      expectedExternalWorkspaceId: "external",
    });
  } finally {
    open.mockRestore();
    await dispose();
  }
});

it("uses only approved landing fields and retains the raw click ID for the standalone handoff", async () => {
  const registry = gameRegistry("101");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response(null, { status: 401 })),
  );
  const { shell, dispose } = setup(
    "/studios/game?utm_source=new&utm_content=hello%00world&od_campaign_id=partner&tracking_context=invalid&expectedAppUserId=wrong&targetPath=wrong",
    registry,
  );
  const storage = browserStorage("session");
  const key = "openmotion:tracking:landing_attribution";
  const id = crypto.randomUUID();
  storage.setItem(
    key,
    JSON.stringify({ utm_medium: "stale", od_campaign_id: "older", tracking_context: id }),
  );
  shell.storage.set("auth.silent-opt-out", "1");
  try {
    await shell.billing.getSummary();
    const link = shell.billing.headerPricingLink({ trackingProduct: "opengame" }, id)!;
    const params = new URL(link.href).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      od_entry_id: "opengame-" + id,
      utm_source: "new",
      od_campaign_id: "partner",
      tracking_context: id,
      targetPath: "/pricing",
    });
    for (const field of ["utm_medium", "utm_content", "expectedAppUserId", "requireAuth"])
      expect(params.has(field)).toBe(false);
    expect(link.click("studio", "pointer").event.properties).toMatchObject({ entry_id: id });
  } finally {
    storage.removeItem(key);
    shell.storage.remove("auth.silent-opt-out");
    await dispose();
  }
});
