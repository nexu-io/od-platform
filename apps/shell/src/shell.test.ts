import { execFileSync } from "node:child_process";
import { productApiPrefix } from "@opendesignai/contracts";
import migration from "../../../registry/migration.json" with { type: "json" };
import { describe, expect, it, vi } from "vitest";
import { createProductBridge, offerOf } from "./bridge/product-bridge.ts";
import type { ShellProduct } from "./products/catalog.ts";
import type { ShellRegistry } from "./registry.ts";
import type { HistoryCoordinator } from "./routing/history.ts";
import { createShell, resolveHome, shellOffer } from "./shell.ts";

function product(name: string, loadable: boolean): ShellProduct {
  return {
    name,
    basePath: `/${name}`,
    features: {},
    source: undefined,
    negotiation: loadable
      ? {
          load: true,
          outcome: "load",
          problems: [],
          missingRequired: [],
          missingOptional: [],
          unknownFields: [],
        }
      : undefined,
    manifest: loadable ? ({ name, od: { app: {} } } as ShellProduct["manifest"]) : undefined,
  } as ShellProduct;
}

const history = {} as HistoryCoordinator;

function shellFor(registry: ShellRegistry) {
  const setDocumentTitle = vi.fn<(title: string) => void>();
  const shell = createShell({
    registry,
    loaders: [],
    history,
    languages: ["en"],
    ask: () => true,
    setDocumentTitle,
    defaultTitle: "OpenDesign",
  });
  return { shell, setDocumentTitle };
}

describe("resolveHome", () => {
  const products = [product("motion", false), product("alpha", true)];

  it("uses the registry's home when it leads into an enabled product", () => {
    expect(resolveHome("/alpha/explore?tab=new", products)).toBe("/alpha/explore?tab=new");
  });

  it("falls back to the first product that can load, then the first product", () => {
    expect(resolveHome("/game/explore", products)).toBe("/alpha");
    expect(resolveHome(undefined, [product("motion", false)])).toBe("/motion");
    expect(resolveHome("/motion", [])).toBeNull();
  });
});

describe("shellOffer", () => {
  it("can generate the capability snapshot in native Node", () => {
    const entry = new URL("./shell-offer.ts", import.meta.url).href;
    const script = `
      import { shellOffer } from ${JSON.stringify(entry)};
      if (typeof window !== "undefined" || typeof document !== "undefined") process.exit(1);
      console.log(JSON.stringify([shellOffer(), shellOffer("/product-service")]));
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
      encoding: "utf8",
    });
    const registry = { products: [{ name: "alpha" }] };
    const local = shellFor(registry).shell;
    const configured = shellFor({ ...registry, services: { product: "/product-service" } }).shell;
    expect(JSON.parse(output)).toEqual(
      [local, configured].map((shell) => offerOf(shell.providersFor("alpha"))),
    );
  });

  it("offers the implemented and degraded capabilities at spec version 1", () => {
    const offer = shellOffer();
    expect(offer.specVersion).toBe("1");
    expect(offer.capabilities.map((c) => c.name).toSorted()).toEqual([
      "billing",
      "campaigns",
      "chrome",
      "events",
      "i18n",
      "projects",
      "session",
      "storage",
      "tracking",
    ]);
    expect(
      offer.capabilities
        .filter(({ status }) => status === "available")
        .map(({ name }) => name)
        .toSorted(),
    ).toEqual(["campaigns", "chrome", "events", "i18n", "projects", "storage", "tracking"]);
  });

  it("offers the billing and models providers as available when the service is configured", () => {
    const { capabilities } = shellOffer("/product-service");
    expect(capabilities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "billing", status: "available" }),
        expect.objectContaining({ name: "models", status: "available" }),
      ]),
    );
  });
});

describe("chrome@1 settings", () => {
  it("opens Models when a product asks for the legacy Providers section", async () => {
    const { shell } = shellFor({ products: [{ name: "alpha" }] });
    const navigate = vi.fn<typeof shell.navigation.navigate>();
    shell.navigation = { ...shell.navigation, navigate };
    const { bridge } = createProductBridge("alpha", shell.providersFor("alpha"));
    await bridge.invoke("chrome@1", "openSettings", { section: "providers" });
    expect(navigate).toHaveBeenCalledWith("/settings/models");
  });

  it("acknowledges known sections and sends unknown sections to settings home", async () => {
    const { shell } = shellFor({ products: [{ name: "alpha" }] });
    const navigate = vi.fn<typeof shell.navigation.navigate>();
    shell.navigation = { ...shell.navigation, navigate };
    const { bridge } = createProductBridge("alpha", shell.providersFor("alpha"));
    for (const section of ["models", "appearance", "unlisted"]) {
      await expect(bridge.invoke("chrome@1", "openSettings", { section })).resolves.toEqual({
        ok: true,
        data: null,
      });
    }
    expect(navigate.mock.calls).toEqual([
      ["/settings/models"],
      ["/settings/appearance"],
      ["/settings"],
    ]);
  });
});

describe("tracking@1", () => {
  it.each([
    ...migration.prefixes.flatMap((prefix) => [prefix, `${prefix}/`]),
    productApiPrefix(migration.product),
  ])("does not send Game events through the legacy Motion service at %s", async (prefix) => {
    const request = vi.fn<typeof fetch>(async (_url, init) =>
      Response.json(init?.method === "POST" ? { accepted: true } : { enabled: true }),
    );
    vi.stubGlobal("fetch", request);
    const { shell } = shellFor({
      products: [{ name: "motion" }, { name: "game" }],
      services: { product: prefix },
    });
    const motion = createProductBridge("motion", shell.providersFor("motion")).bridge;
    const game = createProductBridge("game", shell.providersFor("game")).bridge;
    const event = { event: "session_start" };
    try {
      await expect(game.invoke("tracking@1", "track", event)).resolves.toEqual({
        ok: true,
        data: { accepted: false },
      });
      await expect(motion.invoke("tracking@1", "track", event)).resolves.toEqual({
        ok: true,
        data: { accepted: true },
      });
      await motion.invoke("tracking@1", "flush");
      const posted = request.mock.calls.filter(([, init]) => init?.method === "POST");
      expect(posted).toHaveLength(1);
      expect(JSON.parse(String(posted[0]?.[1]?.body))).toMatchObject({
        events: [expect.objectContaining(event)],
      });
    } finally {
      shell.tracking.setConsent(false);
      vi.unstubAllGlobals();
    }
  });

  it("exposes the available provider on the product bridge and disables tracking without configuration", async () => {
    const { shell } = shellFor({ products: [{ name: "alpha" }] });
    const { bridge } = createProductBridge("alpha", shell.providersFor("alpha"));
    await expect(bridge.capabilities()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "tracking", version: "1.0.0", status: "available" }),
      ]),
    );
    await expect(bridge.invoke("tracking@1", "track", { event: "session_start" })).resolves.toEqual(
      {
        ok: true,
        data: { accepted: false },
      },
    );
  });
});

describe("i18n@1", () => {
  it("offers supported locales and broadcasts only after changing the saved choice", async () => {
    const storage = new Map([["motion.studio.locale", "ja"]]);
    const setLocale = vi.fn<(locale: string) => void>();
    const shell = createShell({
      registry: { products: [{ name: "alpha" }, { name: "beta" }] },
      loaders: [],
      history,
      languages: ["en"],
      ask: () => true,
      setDocumentTitle() {},
      defaultTitle: "OpenDesign",
      storage: {
        open: () => ({
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => {
            storage.set(key, value);
          },
          removeItem: (key) => {
            storage.delete(key);
          },
        }),
      },
    });
    const alpha = createProductBridge("alpha", shell.providersFor("alpha"));
    const beta = createProductBridge("beta", shell.providersFor("beta"));
    for (const [name, mounted] of [
      ["alpha", alpha],
      ["beta", beta],
    ] as const) {
      shell.sessions.register(name, { emit: mounted.emit, disposed: Promise.resolve() });
      mounted.bridge.subscribe("i18n@1", "localeChanged", (payload) => {
        expect(storage.get("od.shell.v1.locale")).toBe("zh-CN");
        expect(payload).toEqual({ locale: "zh-CN" });
        setLocale(name);
      });
    }
    await expect(alpha.bridge.invoke("i18n@1", "getLocale")).resolves.toEqual({
      ok: true,
      data: { locale: "ja" },
    });
    expect(storage.get("od.shell.v1.locale")).toBe("ja");
    expect(storage.get("motion.studio.locale")).toBe("ja");
    const list = await alpha.bridge.invoke<{ locales: unknown[] }>("i18n@1", "listLocales");
    expect(list).toMatchObject({
      ok: true,
      data: {
        locales: expect.arrayContaining([
          { code: "zh-CN", label: "简体中文" },
          { code: "pt-BR", label: "Português (BR)" },
        ]),
      },
    });
    expect(list.ok && list.data.locales).toHaveLength(11);
    await expect(
      alpha.bridge.invoke("i18n@1", "setLocale", { locale: "zh-HK" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
    for (let repeat = 0; repeat < 2; repeat++) {
      await expect(
        alpha.bridge.invoke("i18n@1", "setLocale", { locale: "zh-CN" }),
      ).resolves.toEqual({
        ok: true,
        data: { locale: "zh-CN" },
      });
    }
    expect(shell.locale).toBe("zh-CN");
    expect(setLocale.mock.calls).toEqual([["alpha"], ["beta"]]);
    expect(storage.get("motion.studio.locale")).toBe("zh-CN");
  });
});

describe("billing@1", () => {
  it("attributes a shell checkout to the configured home product", async () => {
    const assign = vi.fn<(url: string) => void>();
    const browser = { parent: {} as object };
    browser.parent = browser;
    vi.stubGlobal("window", browser);
    vi.stubGlobal("location", { origin: "https://shell.example.test", assign });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })),
    );
    try {
      const shell = createShell({
        registry: {
          products: [{ name: "alpha" }, { name: "beta" }],
          home: "/beta/explore",
          links: { pricing: "https://pricing.example.test/pricing/" },
        },
        loaders: [
          {
            sourceFor({ name }) {
              return {
                kind: "remote",
                manifest: {
                  name,
                  title: name,
                  version: "1.0.0",
                  specVersion: "1",
                  od: {
                    kind: "product",
                    capabilities: ["billing@1"],
                    app: { mount: { version: "1", expose: "./App" } },
                    tracking: { product: `${name}-web` },
                  },
                },
                load: async () => ({ mount: () => ({ unmount() {} }) }),
              };
            },
          },
        ],
        history: { ...history, href: () => "/alpha/editor" },
        languages: ["en"],
        ask: () => true,
        setDocumentTitle() {},
        defaultTitle: "OpenDesign",
      });
      expect(await shell.billing.openCheckout({})).toEqual({ ok: true, data: { opened: true } });
      const shellParams = new URL(assign.mock.calls[0]![0]).searchParams;
      expect(shellParams.get("od_origin")).toBe("beta-web");
      expect(shellParams.get("utm_source")).toBe("beta-web");

      const { bridge } = createProductBridge("alpha", shell.providersFor("alpha"));
      await expect(bridge.invoke("billing@1", "openCheckout")).resolves.toEqual({
        ok: true,
        data: { opened: true },
      });
      const productParams = new URL(assign.mock.calls[1]![0]).searchParams;
      expect(productParams.get("od_origin")).toBe("alpha-web");
      expect(productParams.get("utm_source")).toBe("alpha-web");
      expect(productParams.get("od_entry_id")).not.toBe(shellParams.get("od_entry_id"));

      expect(shell.openCampaignCheckout({})).toEqual({ ok: true, data: { opened: true } });
      const campaignParams = new URL(assign.mock.calls[2]![0]).searchParams;
      expect(campaignParams.get("od_origin")).toBe("alpha-web");
      expect(campaignParams.get("utm_source")).toBe("alpha-web");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("projects@1", () => {
  it("exposes the active project to the frame and emits changes through the bridge", async () => {
    const { shell } = shellFor({ products: [{ name: "alpha" }] });
    const { bridge } = createProductBridge("alpha", shell.providersFor("alpha"));
    const changed = vi.fn<(payload: unknown) => void>();
    const frameChanged = vi.fn<() => void>();
    const off = bridge.subscribe("projects@1", "activeChanged", changed);
    const stop = shell.projects.subscribe(frameChanged);
    const project = { id: "current", href: "/alpha/editor/current" };

    await expect(bridge.invoke("projects@1", "setActive", { project })).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(shell.projects.getActive()).toEqual(project);
    expect(changed.mock.calls).toEqual([[{ project }]]);
    shell.projects.clear("beta");
    expect(shell.projects.getActive()).toEqual(project);
    shell.projects.clear("alpha");
    expect(shell.projects.getActive()).toBeNull();
    expect(frameChanged).toHaveBeenCalledTimes(2);
    off();
    stop();
  });

  it.each([
    ["javascript:alert(1)"],
    ["JavaScript:alert(1)"],
    [" javascript:alert(1)"],
    ["\tjavascript:alert(1)"],
    ["java\nscript:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["vbscript:msgbox(1)"],
    ["//evil.example"],
    ["/\\evil.example"],
    ["\\\\evil.example"],
    ["/..//evil.example"],
    ["/./x"],
    ["/a/../../b"],
    ["https://evil.example"],
    ["http:/evil.example"],
    ["/\u2028x"],
    ["/\u00a0x"],
    ["/x\u0000"],
    ["/x y"],
    [""],
    ["relative/path"],
    [null],
    [123],
    [{}],
    [["/a"]],
  ])(
    "rejects an invalid project href without changing the active project: %j",
    async (href: unknown) => {
      const { shell } = shellFor({ products: [{ name: "alpha" }] });
      const { bridge } = createProductBridge("alpha", shell.providersFor("alpha"));
      const project = { id: "current", title: "Current", href: "/alpha/editor/current" };
      await expect(bridge.invoke("projects@1", "setActive", { project })).resolves.toEqual({
        ok: true,
        data: null,
      });
      const changed = vi.fn<(payload: unknown) => void>();
      const off = bridge.subscribe("projects@1", "activeChanged", changed);
      await expect(
        bridge.invoke("projects@1", "setActive", { project: { id: "next", href } }),
      ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
      await expect(bridge.invoke("projects@1", "getActive")).resolves.toEqual({
        ok: true,
        data: { project },
      });
      expect(changed).not.toHaveBeenCalled();
      off();
    },
  );
});

describe("createShell", () => {
  it("keeps a remounted product's guard when the retired mount clears its old slot", async () => {
    const { shell } = shellFor({ products: [{ name: "alpha" }] });
    let guardActive = true;
    const old = createProductBridge(
      "alpha",
      shell.providersFor("alpha", () => guardActive),
    );
    await old.bridge.invoke("chrome@1", "setLeaveGuard", {
      id: "editor",
      guard: { message: "Old" },
    });
    guardActive = false;
    shell.guards.clear("alpha");
    const current = createProductBridge("alpha", shell.providersFor("alpha"));
    await current.bridge.invoke("chrome@1", "setLeaveGuard", {
      id: "editor",
      guard: { message: "Current" },
    });
    await old.bridge.invoke("chrome@1", "setLeaveGuard", { id: "editor", guard: null });
    expect(shell.guards.get("alpha")).toEqual({ message: "Current" });
  });

  it("confirms an active leave through only the departing product's bridge", async () => {
    vi.useFakeTimers();
    try {
      const { shell } = shellFor({ products: [{ name: "alpha" }, { name: "beta" }] });
      const alpha = createProductBridge("alpha", shell.providersFor("alpha"));
      const beta = createProductBridge("beta", shell.providersFor("beta"));
      await alpha.bridge.invoke("chrome@1", "setLeaveGuard", {
        guard: { message: "Saving" },
        id: "editor",
      });
      let payload: unknown;
      alpha.bridge.subscribe("chrome@1", "leaveRequested", (event) => {
        payload = event;
      });
      const left = shell.guards.confirmLeave("alpha", "navigate", (requestId, reason) =>
        alpha.emit("chrome@1", "leaveRequested", { requestId, reason }),
      );
      expect(payload).toEqual({ reason: "navigate", requestId: expect.any(String) });
      const { requestId } = payload as { requestId: string };
      await expect(
        beta.bridge.invoke("chrome@1", "confirmLeave", { requestId }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "CONFLICT" },
      });
      expect(vi.getTimerCount()).toBe(1);
      await expect(alpha.bridge.invoke("chrome@1", "confirmLeave", { requestId })).resolves.toEqual(
        {
          ok: true,
          data: null,
        },
      );
      await expect(left).resolves.toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(shell.guards.get("alpha")).toEqual({ message: "Saving" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives each product its own switches from the registry", () => {
    const { shell } = shellFor({
      products: [{ name: "motion", features: { diskless: true } }, { name: "constructor" }],
    });
    expect(shell.products.map((p) => [p.name, p.features])).toEqual([
      ["motion", { diskless: true }],
      ["constructor", {}],
    ]);
  });

  it("redirects old URLs only into products this environment enables", () => {
    const location = { pathname: "/editor/p_1", search: "?from=mail", hash: "#top" };
    expect(shellFor({ products: [{ name: "motion" }] }).shell.redirect(location)).toBe(
      "/motion/editor/p_1?from=mail#top",
    );
    expect(shellFor({ products: [{ name: "alpha" }] }).shell.redirect(location)).toBeNull();
  });

  it.each(["success", "cancel"])("opens Explore for a %s checkout return", (checkout) => {
    const search = `?checkout=${checkout}&source=pricing%20page`;
    const hash = "#return";
    const location = { pathname: "/", search, hash };
    expect(shellFor({ products: [{ name: "motion" }] }).shell.redirect(location)).toBe(
      `/motion/explore${search}${hash}`,
    );
    expect(shellFor({ products: [{ name: "alpha" }] }).shell.redirect(location)).toBeNull();
  });

  it.each(["?utm_source=partner&utm_content=a%20b", "?od_entry_source=partner"])(
    "opens Explore with the original attribution in /%s",
    (search) => {
      const { shell } = shellFor({ products: [{ name: "motion" }] });
      expect(shell.redirect({ pathname: "/", search, hash: "#landing" })).toBe(
        `/motion/explore${search}#landing`,
      );
    },
  );

  it.each([
    ["?page=skills", ""],
    ["?project=p_1", ""],
    ["?session=s_1", ""],
    ["?templates=1", ""],
    ["?templates=1&view=creators", ""],
    ["?hostChrome=1", ""],
    ["", "#project/p_1"],
  ])("preserves the legacy root bookmark /%s%s with attribution", (query, hash) => {
    const { shell } = shellFor({ products: [{ name: "motion" }] });
    for (const parameter of ["checkout=success", "utm_source=partner", "od_entry_source=partner"]) {
      const search = query ? `${query}&${parameter}` : `?${parameter}`;
      expect(shell.redirect({ pathname: "/", search, hash })).toBe(`/motion/${search}${hash}`);
    }
  });

  it.each([
    ["/game", "/motion/studios/game"],
    ["/game/arcade/level", "/motion/studios/game/arcade/level"],
    ["/studios/game", "/motion/studios/game"],
    ["/studios/game/arcade/level", "/motion/studios/game/arcade/level"],
  ])("keeps the old %s owned by Motion", (pathname, motionTarget) => {
    const search = "?game=arcade&source=old";
    const hash = "#play";
    const location = { pathname, search, hash };
    expect(shellFor({ products: [{ name: "motion" }] }).shell.redirect(location)).toBe(
      `${motionTarget}${search}${hash}`,
    );
  });

  it.each([
    ["/studios/game/editor/p_1", "", "", null],
    ["/game/editor", "?lang=en", "#new", "/studios/game/editor?lang=en#new"],
    ["/game/editor/", "", "", "/studios/game/editor/"],
    ["/studios/game/editor", "", "", null],
    ["/studios/game/editor/", "", "", null],
    ["/studios/game", "", "", null],
    ["/game", "?game=id", "#play", "/studios/game?game=id#play"],
    ["/game/app/editor/p_1", "", "", "/studios/game/editor/p_1"],
    ["/studios/game/app/explore", "?x=1&x=2", "#play", "/studios/game/explore?x=1&x=2#play"],
    ["/game/old-id", "", "", "/motion/studios/game/old-id"],
    ["/studios/game/old-id", "", "", "/motion/studios/game/old-id"],
    ["/studios/game/shorts", "", "", "/motion/studios/game/shorts"],
    ["/studios/game/arcade/level", "", "", "/motion/studios/game/arcade/level"],
    ["/game/application", "", "", "/motion/studios/game/application"],
    ["/Game/app", "", "", "/motion/studios/game/app"],
    [
      "/",
      "?page=game&id=X%2FY&tab=a&tab=b&next=%2F",
      "#play",
      "/studios/game?game=X%2FY&tab=a&tab=b&next=%2F#play",
    ],
    ["/", "?id=old&game=new&page=game", "", "/studios/game?game=new"],
    ["/", "?page=game&game=&id=old", "", "/studios/game?game=old"],
    ["/", "?page=game&id=", "", "/studios/game"],
    ["/", "?page=game&page=skills", "", "/motion/?page=game&page=skills"],
    ["/", "?page=game&checkout=success", "", "/motion/?page=game&checkout=success"],
    ["/", "?page=game", "#project/p", "/motion/?page=game#project/p"],
    ["/", "?page=game&session=x", "", "/motion/?page=game&session=x"],
    ["/", "?page=game&embed=1", "", "/motion/?page=game&embed=1"],
    ["/motion/studios/game/p_1", "", "", null],
    ["/", "?utm_source=partner", "#landing", "/studios/game?utm_source=partner#landing"],
    ["/", "", "#landing", "/studios/game#landing"],
    [
      "/",
      "?checkout=success&from=pricing",
      "#return",
      "/motion/explore?checkout=success&from=pricing#return",
    ],
    ["/", "?embed=0&embed=1&checkout=cancel", "", "/motion/?embed=0&embed=1&checkout=cancel"],
    ["/", "?page=unknown", "", "/studios/game?page=unknown"],
    [
      "/",
      "?page=skills&od_entry_source=partner",
      "",
      "/motion/?page=skills&od_entry_source=partner",
    ],
    ["/", "?project=p_1", "#project/p_1", "/motion/?project=p_1#project/p_1"],
  ])("routes composed location %s%s%s", (pathname, search, hash, target) => {
    const { shell } = shellFor({
      products: [{ name: "motion" }, { name: "game" }],
      home: "/studios/game",
    });
    expect(shell.home).toBe("/studios/game");
    expect(shell.redirect({ pathname, search, hash })).toBe(target);
  });

  it("normalizes old app links only once when Game runs alone", () => {
    const { shell } = shellFor({ products: [{ name: "game" }] });
    for (const path of ["/game", "/game/app/", "/studios/game/app"]) {
      expect(shell.redirect({ pathname: path, search: "", hash: "" })).toBe("/studios/game");
    }
    expect(shell.redirect({ pathname: "/studios/game", search: "", hash: "" })).toBeNull();
  });

  it("preserves configured home parameters alongside new root attribution", () => {
    const { shell } = shellFor({
      products: [{ name: "motion" }, { name: "game" }],
      home: "/studios/game?tab=new#default",
    });
    expect(shell.redirect({ pathname: "/", search: "?", hash: "#" })).toBeNull();
    expect(shell.redirect({ pathname: "/", search: "?utm_content=a%20b", hash: "#landing" })).toBe(
      "/studios/game?utm_content=a%20b&tab=new#landing",
    );
  });

  it("keeps the registry's links and has no navigation until connected", () => {
    const { shell } = shellFor({ products: [], links: { mcpSetup: "/motion/mcp-setup" } });
    expect(shell.links).toEqual({ mcpSetup: "/motion/mcp-setup" });
    expect(shell.home).toBeNull();
    expect(() => shell.navigation.navigate("/")).toThrow("not connected");
  });

  it("lets only the mounted product set the title, and resets it when that product leaves", async () => {
    const { shell, setDocumentTitle } = shellFor({
      products: [{ name: "alpha" }, { name: "beta" }],
    });
    const release = shell.sessions.register("alpha", {
      emit: () => 0,
      disposed: Promise.resolve(),
    });
    const invoke = async (name: string, title: string | null) => {
      const chrome = shell.providersFor(name).find((p) => p.id === "chrome@1");
      await chrome?.methods.setTitle?.({ title }, { product: name, emit: () => 0 });
    };
    await invoke("beta", "Beta");
    await invoke("alpha", "Alpha editor");
    shell.resetTitle("beta");
    release();
    shell.resetTitle("alpha");
    expect(setDocumentTitle.mock.calls).toEqual([["Alpha editor"], ["OpenDesign"]]);
  });
});
