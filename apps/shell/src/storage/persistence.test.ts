import { describe, expect, it, vi } from "vitest";
import type { LegacyStorageKey } from "@opendesignai/contracts";
import { checkHost } from "@opendesignai/contracts/testing";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { storageProvider } from "../bridge/storage.ts";
import { motionMount } from "../../../../registry/shell-mount.ts";
import type { ShellRegistry } from "../registry.ts";
import { resolveShellLocale } from "../i18n/locale.ts";
import { createShell } from "../shell.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import { LEGACY_THEME_KEY } from "./legacy-preferences.ts";
import { createPersistence, type StorageBackend } from "./persistence.ts";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  } satisfies StorageBackend;
}

function stores() {
  const local = memory();
  const session = memory();
  return {
    local,
    session,
    open: (area: "local" | "session") => (area === "local" ? local : session),
  };
}

const mapped: LegacyStorageKey[] = [
  { key: "draft", legacy: "old-draft" },
  { key: "draft:*", legacy: "old-draft:*", area: "session" },
];

function shellFor(dualWrite: boolean) {
  const storage = stores();
  const shell = createShell({
    registry: { products: [{ name: "alpha" }, { name: "beta" }] },
    loaders: [
      {
        sourceFor: ({ name }) => ({
          kind: "package",
          manifest: {
            name,
            specVersion: "1",
            version: "0.0.0",
            title: name,
            od: {
              kind: "product",
              capabilities: ["storage@1"],
              app: { mount: { expose: "./App", version: "1" } },
              storage: { schemaVersion: 2, legacyKeys: name === "alpha" ? mapped : [] },
            },
          },
          load: async () => ({}),
        }),
      },
    ],
    history: {} as HistoryCoordinator,
    languages: ["en"],
    ask: () => true,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
    storage: { open: storage.open, dualWrite },
  });
  const alpha = createProductBridge("alpha", shell.providersFor("alpha"));
  const beta = createProductBridge("beta", shell.providersFor("beta"));
  shell.sessions.register("alpha", { emit: alpha.emit, disposed: Promise.resolve() });
  return { ...storage, alpha, beta };
}

describe("storage@1", () => {
  it("runs the shared host checks against the real shell with manifest storage bindings", async () => {
    const { alpha, local } = shellFor(false);
    const result = await checkHost(alpha.bridge, {
      storage: {
        key: "draft",
        legacyKey: "old-draft",
        schemaVersion: 2,
        read: local.getItem,
        seed: local.setItem,
      },
    });
    expect(result.ok).toBe(true);
    expect(result.checks.every(({ status }) => status === "pass")).toBe(true);
  });

  it.each([true, false])(
    "only dual-writes an allowlisted key when enabled (%s)",
    async (dualWrite) => {
      const { alpha, beta, local, session } = shellFor(dualWrite);
      local.setItem("old-draft", "old local");
      local.setItem("old-draft:p_123", "wrong area");
      session.setItem("old-draft:p_123", "old session");
      local.setItem("other", "old unlisted");

      const set = (key: string, area?: "session") =>
        alpha.bridge.invoke("storage@1", "set", { key, value: "new", ...(area && { area }) });
      for (const result of [
        await set("draft"),
        await set("draft:p_123", "session"),
        await set("other"),
      ]) {
        expect(result).toEqual({ ok: true, data: null });
      }

      expect(local.getItem("od.alpha.v2.draft")).toBe("new");
      expect(session.getItem("od.alpha.v2.draft:p_123")).toBe("new");
      expect(local.getItem("od.alpha.v2.other")).toBe("new");
      expect(local.getItem("old-draft")).toBe(dualWrite ? "new" : "old local");
      expect(session.getItem("old-draft:p_123")).toBe(dualWrite ? "new" : "old session");
      expect(local.getItem("old-draft:p_123")).toBe("wrong area");
      expect(local.getItem("other")).toBe("old unlisted");

      await expect(beta.bridge.invoke("storage@1", "get", { key: "draft" })).resolves.toEqual({
        ok: true,
        data: { value: null },
      });
      await expect(alpha.bridge.invoke("storage@1", "remove", { key: "draft" })).resolves.toEqual({
        ok: true,
        data: null,
      });
      expect(local.getItem("old-draft")).toBe(dualWrite ? null : "old local");
      await expect(alpha.bridge.invoke("storage@1", "get", { key: "draft" })).resolves.toEqual({
        ok: true,
        data: { value: null },
      });
    },
  );

  it.each([
    { key: "" },
    { key: "some space" },
    { key: "a".repeat(129) },
    { key: "draft", area: null },
    { key: "draft", area: "disk" },
  ])("rejects invalid arguments %j", async (params) => {
    const { alpha } = shellFor(true);
    for (const method of ["get", "set", "remove"]) {
      await expect(
        alpha.bridge.invoke("storage@1", method, { ...params, value: "new" }),
      ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    }
  });

  it("rejects non-string values", async () => {
    const { alpha } = shellFor(true);
    await expect(
      alpha.bridge.invoke("storage@1", "set", { key: "draft", value: 42 }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
  });

  it("reports quota errors and rolls back a write if the legacy copy fails", async () => {
    const local = memory();
    local.setItem("od.alpha.v1.draft", "current");
    local.setItem("old-draft", "previous");
    const store = {
      ...local,
      setItem(key: string, value: string) {
        if (key === "old-draft") throw new DOMException("Full", "QuotaExceededError");
        local.setItem(key, value);
      },
    };
    const persistence = createPersistence({
      open: () => store,
      legacyKeys: new Map([["alpha", mapped]]),
    });
    const { bridge } = createProductBridge("alpha", [
      storageProvider(persistence.forProduct("alpha")),
    ]);
    await expect(
      bridge.invoke("storage@1", "set", { key: "draft", value: "new" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "QUOTA_EXCEEDED" } });
    expect(local.getItem("od.alpha.v1.draft")).toBe("current");
    expect(local.getItem("old-draft")).toBe("previous");
  });
});

describe("persistence", () => {
  it.each([true, false])("frees space for the removal marker with dual-write %s", (dualWrite) => {
    const current = "od.alpha.v2.draft";
    const marker = `od.shell.v1.legacy-migrated.${current}`;
    const legacy = "old-draft";
    const local = memory();
    const saved = "x".repeat(8_192);
    local.setItem(legacy, saved);
    local.setItem(current, saved);
    const store = {
      ...local,
      setItem(key: string, value: string) {
        if (key === marker && (local.getItem(current) || (dualWrite && local.getItem(legacy)))) {
          throw new DOMException("Full", "QuotaExceededError");
        }
        local.setItem(key, value);
      },
    };
    const options = { open: () => store, dualWrite, legacyKeys: new Map([["alpha", mapped]]) };
    createPersistence(options).forProduct("alpha", 2).remove("draft");

    expect(local.getItem(current)).toBeNull();
    expect(local.getItem(legacy)).toBe(dualWrite ? null : saved);
    expect(local.getItem(marker)).toBe("1");
    local.setItem(legacy, "written by the old SPA");
    expect(createPersistence(options).forProduct("alpha", 2).get("draft")).toBeNull();
  });

  it("restores both copies when the removal marker still exceeds quota", async () => {
    const local = memory();
    local.setItem("od.alpha.v1.draft", "current");
    local.setItem("old-draft", "previous");
    const marker = "od.shell.v1.legacy-migrated.od.alpha.v1.draft";
    const store = {
      ...local,
      setItem(key: string, value: string) {
        if (key === marker) throw new DOMException("Full", "QuotaExceededError");
        local.setItem(key, value);
      },
    };
    const persistence = createPersistence({
      open: () => store,
      legacyKeys: new Map([["alpha", mapped]]),
    });
    const { bridge } = createProductBridge("alpha", [
      storageProvider(persistence.forProduct("alpha")),
    ]);
    await expect(bridge.invoke("storage@1", "remove", { key: "draft" })).resolves.toMatchObject({
      ok: false,
      error: { code: "QUOTA_EXCEEDED" },
    });
    expect(local.getItem("od.alpha.v1.draft")).toBe("current");
    expect(local.getItem("old-draft")).toBe("previous");
    expect(local.getItem(marker)).toBeNull();
  });

  it.each(["theme", "product"] as const)(
    "retains both legacy preference fields when the %s write starts first",
    (first) => {
      const local = memory();
      const prefs = LEGACY_THEME_KEY;
      local.setItem(prefs, '{"theme":"dark","panel":1}');
      let duringRead: (() => void) | undefined;
      const store = {
        ...local,
        getItem(key: string) {
          const previous = local.getItem(key);
          if (key === prefs && duringRead) {
            const write = duringRead;
            duringRead = undefined;
            write();
          }
          return previous;
        },
      };
      const options = {
        open: () => store,
        legacyKeys: new Map([["alpha", [{ key: "ui", legacy: prefs }]]]),
      };
      const { shell } = createPersistence(options);
      const product = createPersistence(options).forProduct("alpha");
      const writeTheme = () => shell.set("theme", '{"theme":"light"}');
      const writeProduct = () => product.set("ui", '{"panel":2}');
      duringRead = first === "theme" ? writeProduct : writeTheme;
      const writeFirst = first === "theme" ? writeTheme : writeProduct;
      writeFirst();

      expect(shell.get("theme")).toBe('{"theme":"light"}');
      expect(product.get("ui")).toBe('{"panel":2}');
      expect(JSON.parse(local.getItem(prefs) ?? "{}")).toEqual({ theme: "light", panel: 2 });
    },
  );

  it.each(["opaque", "", '{ "panel": 2 }'])(
    "preserves the original product preferences %j when there is no legacy theme to clear",
    (value) => {
      const { local, open } = stores();
      const prefs = LEGACY_THEME_KEY;
      const persistence = createPersistence({
        open,
        legacyKeys: new Map([["alpha", [{ key: "ui", legacy: prefs }]]]),
      });
      const product = persistence.forProduct("alpha");
      product.set("ui", value);
      persistence.shell.remove("theme");

      expect(product.get("ui")).toBe(value);
      expect(local.getItem(prefs)).toBe(value);
    },
  );

  it("clears legacy theme fields while retaining product preferences", () => {
    const { local, open } = stores();
    const prefs = LEGACY_THEME_KEY;
    local.setItem(prefs, '{"theme":"dark","embeddedTheme":"system","panel":2}');
    const { shell } = createPersistence({ open });
    shell.remove("theme");

    expect(shell.get("theme")).toBeNull();
    expect(local.getItem(prefs)).toBe('{"panel":2}');
  });

  it("copies an old value once, prefers the new one and preserves the source", () => {
    const { local, session, open } = stores();
    const options = { open, dualWrite: false, legacyKeys: new Map([["alpha", mapped]]) };
    const product = createPersistence(options).forProduct("alpha", 2);
    local.setItem("old-draft", "old");
    expect(product.get("draft")).toBe("old");
    expect(local.getItem("od.alpha.v2.draft")).toBe("old");
    expect(local.getItem("old-draft")).toBe("old");
    local.setItem("od.alpha.v2.draft", "new");
    expect(product.get("draft")).toBe("new");
    local.removeItem("od.alpha.v2.draft");
    expect(createPersistence(options).forProduct("alpha", 2).get("draft")).toBeNull();

    session.setItem("old-draft:p_123", "old");
    product.remove("draft:p_123", "session");
    expect(
      createPersistence(options).forProduct("alpha", 2).get("draft:p_123", "session"),
    ).toBeNull();
    expect(session.getItem("old-draft:p_123")).toBe("old");
  });

  it("uses a pre-existing scoped value before attempting any legacy migration", () => {
    const { local, open } = stores();
    local.setItem("od.alpha.v2.draft", "current");
    local.setItem("old-draft", "previous");
    const persistence = createPersistence({ open, legacyKeys: new Map([["alpha", mapped]]) });

    expect(persistence.forProduct("alpha", 2).get("draft")).toBe("current");
    expect(local.getItem("old-draft")).toBe("previous");
    expect(local.getItem("od.shell.v1.legacy-migrated.od.alpha.v2.draft")).toBeNull();
  });

  it("disables colliding claims in the same area, including prefix intersections", () => {
    const { local, session, open } = stores();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const legacyKeys = new Map<string, LegacyStorageKey[]>([
      ["alpha", [{ key: "draft:*", legacy: "old:*" }]],
      [
        "beta",
        [
          { key: "draft", legacy: "old:one" },
          { key: "draft:*", legacy: "old:two*" },
        ],
      ],
      ["gamma", [{ key: "draft", legacy: "old:one", area: "session" }]],
    ]);
    try {
      const persistence = createPersistence({ open, legacyKeys });
      local.setItem("old:one", "local");
      local.setItem("old:two123", "local");
      session.setItem("old:one", "session");
      expect(persistence.forProduct("alpha").get("draft:one")).toBeNull();
      expect(persistence.forProduct("beta").get("draft")).toBeNull();
      expect(persistence.forProduct("beta").get("draft:123")).toBeNull();
      persistence.forProduct("alpha").set("draft:one", "isolated");
      expect(local.getItem("old:one")).toBe("local");
      expect(persistence.forProduct("gamma").get("draft", "session")).toBe("session");
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("migrates Motion campaign dismissal while the shell retains its read-only legacy alias", () => {
    const { local, session, open } = stores();
    const banner = "openmotion.black-friday-banner.dismissed-on";
    const modal = "od_bf_magi2_modal_seen";
    local.setItem(banner, "2026-12-10");
    session.setItem(modal, "1");
    const persistence = createPersistence({
      open,
      dualWrite: true,
      legacyKeys: new Map([
        [
          "motion",
          [
            { key: banner, legacy: banner },
            { key: modal, legacy: modal, area: "session" },
          ],
        ],
      ]),
    });
    const motion = persistence.forProduct("motion");
    expect(persistence.shell.get("campaign.black_friday_2026.dismissedOn")).toBe("2026-12-10");
    expect(persistence.shell.get("campaign.black_friday_2026.modalSeen", "session")).toBe("1");
    expect(motion.get(banner)).toBe("2026-12-10");
    expect(motion.get(modal, "session")).toBe("1");
    motion.set(banner, "2026-12-11");
    expect(local.getItem(banner)).toBe("2026-12-11");
  });

  it("rules out exact duplicate claims and aliases into the platform namespace", () => {
    const { local, open } = stores();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const legacyKeys = new Map<string, LegacyStorageKey[]>([
      [
        "alpha",
        [
          { key: "draft", legacy: "old-draft" },
          { key: "new:*", legacy: "od*" },
        ],
      ],
      ["beta", [{ key: "draft", legacy: "old-draft" }]],
    ]);
    try {
      const persistence = createPersistence({ open, legacyKeys });
      local.setItem("old-draft", "previous");
      local.setItem("od.beta.v1.draft", "beta's current value");
      const alpha = persistence.forProduct("alpha");
      expect(alpha.get("draft")).toBeNull();
      expect(persistence.forProduct("beta", 2).get("draft")).toBeNull();
      expect(alpha.get("new:.beta.v1.draft")).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([true, false])(
    "migrates shell device, locale and theme; dual-write is %s",
    (dualWrite) => {
      const { local, open } = stores();
      const prefs = "hf-studio-ui-preferences";
      const legacyKeys = new Map([["alpha", [{ key: prefs, legacy: prefs }]]]);
      const persistence = createPersistence({ open, legacyKeys, dualWrite });
      const product = persistence.forProduct("alpha");
      const shell = persistence.shell;
      local.setItem("openmotion:tracking:device_id", "old-device");
      local.setItem("motion.studio.locale", "en");
      local.setItem(prefs, '{"theme":"dark","embeddedTheme":"system","dockLayout":{} }');

      expect(shell.get("device-id")).toBe("old-device");
      expect(shell.get("locale")).toBe("en");
      expect(shell.get("theme")).toBe('{"theme":"dark","embeddedTheme":"system"}');
      expect(product.get(prefs)).toBe('{"dockLayout":{}}');
      shell.set("device-id", "new-device");
      shell.set("locale", "ja");
      shell.set("theme", '{"theme":"light","embeddedTheme":"dark"}');
      product.set(prefs, '{"dockLayout":{"updated":true}}');
      shell.set("unlisted", "shell only");

      expect(local.getItem("od.shell.v1.device-id")).toBe("new-device");
      expect(local.getItem("od.shell.v1.locale")).toBe("ja");
      expect(local.getItem("od.shell.v1.theme")).toBe('{"theme":"light","embeddedTheme":"dark"}');
      expect(local.getItem("openmotion:tracking:device_id")).toBe(
        dualWrite ? "new-device" : "old-device",
      );
      expect(local.getItem("motion.studio.locale")).toBe(dualWrite ? "ja" : "en");
      expect(JSON.parse(local.getItem(prefs) ?? "{}")).toEqual(
        dualWrite
          ? { theme: "light", embeddedTheme: "dark", dockLayout: { updated: true } }
          : { theme: "dark", embeddedTheme: "system", dockLayout: {} },
      );
      expect(local.getItem("unlisted")).toBeNull();
      product.remove(prefs);
      expect(JSON.parse(local.getItem(prefs) ?? "{}")).toEqual(
        dualWrite
          ? { theme: "light", embeddedTheme: "dark" }
          : { theme: "dark", embeddedTheme: "system", dockLayout: {} },
      );
    },
  );
});

function localeShell(
  registry: ShellRegistry = { products: [{ name: "game" }], ogsdGame: true },
  dualWrite = true,
) {
  const { local, open } = stores();
  const mount = () =>
    createShell({
      registry,
      storage: { open, dualWrite },
      languages: ["fr"],
      history: {
        href: (): string => registry.home ?? "/",
        subscribe: (_listener: () => void) => () => {},
      } as HistoryCoordinator,
      loaders: [],
      ask: () => true,
      setDocumentTitle() {},
      defaultTitle: "OpenDesign",
    });
  return { local, mount, open };
}

describe("locale shared with standalone Motion", () => {
  const current = "od.shell.v1.locale";
  const motion = "motion.studio.locale";
  it.each([
    ["en", "zh-CN"],
    ["zh-CN", "en"],
  ])("follows Motion from %s to %s after migration", async (first, next) => {
    const { local, mount, open } = localeShell();
    local.setItem(motion, first);
    expect(mount().locale).toBe(first);
    local.setItem(motion, next);
    const { shell } = createPersistence({ open, sharedLocale: true });
    expect(resolveShellLocale({ get: (key) => shell.get(key, "local", false) }, ["fr"])).toBe(next);
    expect(local.getItem(current)).toBe(first);
    const game = mount();
    expect(game.locale).toBe(next);
    expect(local.getItem(current)).toBe(next);
    const { bridge } = createProductBridge("game", game.providersFor("game"));
    expect(await bridge.invoke("i18n@1", "getLocale")).toMatchObject({ data: { locale: next } });
    await game.i18n.setLocale({ locale: first });
    expect(local.getItem(motion)).toBe(first);
    expect(mount().locale).toBe(first);
  });

  it.each([
    [true, true, null],
    [true, true, "invalid"],
    [true, false, "en"],
    [false, true, "en"],
  ] as const)(
    "keeps the shell preference with mount=%s dualWrite=%s Motion=%s",
    (mounted, dualWrite, saved) => {
      const { local, mount } = localeShell(
        mounted ? undefined : { products: [{ name: "game" }] },
        dualWrite,
      );
      local.setItem(current, "ja");
      if (saved) local.setItem(motion, saved);
      expect(mount().locale).toBe("ja");
      expect(local.getItem(motion)).toBe(saved);
    },
  );

  it("updates mounted Motion and broadcasts a changed preference only once", () => {
    const { local, mount } = localeShell({
      products: [{ name: "motion" }],
      mount: {
        ...motionMount,
        serviceBase: motionMount.servicePrefix,
        exitOrigin: "https://example.test",
      },
    });
    local.setItem(current, "en");
    local.setItem(motion, "zh-CN");
    const shell = mount();
    expect(shell.locale).toBe("zh-CN");
    const emit = vi.fn<() => number>(() => 1);
    shell.sessions.register("motion", { emit, disposed: Promise.resolve() });
    local.setItem(motion, "ja");
    shell.i18n.refreshLocale();
    shell.i18n.refreshLocale();
    expect(shell.locale).toBe("ja");
    expect(emit).toHaveBeenCalledExactlyOnceWith("i18n@1", "localeChanged", { locale: "ja" });
  });

  it("uses a new Motion choice even when repairing the migrated value fails", () => {
    const { local, mount } = localeShell();
    local.setItem(motion, "en");
    expect(mount().locale).toBe("en");
    local.setItem(motion, "zh-CN");
    vi.spyOn(local, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    expect(mount().locale).toBe("zh-CN");
    expect(local.getItem(current)).toBe("en");
  });
});
