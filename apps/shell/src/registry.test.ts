import { afterEach, describe, expect, it, vi } from "vitest";
import { RESERVED_PRODUCT_NAMES } from "@opendesignai/contracts";
import { REGISTRY_TIMEOUT_MS, loadRegistry, parsePublicRegistry } from "./registry.ts";

/** What `loadRegistry` returns when it cannot use the answer. */
const EMPTY = { products: [] };

type Fetch = Parameters<typeof loadRegistry>[0];

const respond =
  (body: unknown, status = 200): Fetch =>
  async () =>
    new Response(JSON.stringify(body), { status });

/** A gateway that answers after `ms`; `hang` never answers and ignores the abort signal. */
const slow =
  (ms: number | "hang", body: unknown): Fetch =>
  async () => {
    if (ms === "hang") return new Promise<Response>(() => {});
    await new Promise((resolve) => setTimeout(resolve, ms));
    return new Response(JSON.stringify(body));
  };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("loadRegistry", () => {
  it("returns the gateway's enabled products and shell settings", async () => {
    const body = {
      products: [{ name: "motion", features: { diskless: true } }, { name: "game" }],
      home: "/motion/explore",
      defaultLocale: "zh-CN",
      links: { mcpSetup: "/motion/mcp-setup" },
      services: { auth: "/auth", product: "/product-service" },
      telemetry: { sentry: { dsn: "https://example@telemetry.invalid/123" } },
    };
    expect(await loadRegistry(respond(body))).toEqual(body);
  });

  it("falls back to an empty registry when the gateway fails", async () => {
    expect(await loadRegistry(respond({}, 502))).toEqual(EMPTY);
    expect(
      await loadRegistry(async () => {
        throw new Error("offline");
      }),
    ).toEqual(EMPTY);
  });

  it("falls back to an empty registry when the payload has the wrong shape", async () => {
    expect(await loadRegistry(respond({ products: [{ title: "motion" }] }))).toEqual(EMPTY);
    expect(await loadRegistry(respond("motion"))).toEqual(EMPTY);
  });

  it("waits for a gateway that answers within the timeout", async () => {
    vi.useFakeTimers();
    const pending = loadRegistry(slow(REGISTRY_TIMEOUT_MS - 100, { products: [{ name: "a" }] }));
    await vi.advanceTimersByTimeAsync(REGISTRY_TIMEOUT_MS - 100);
    expect(await pending).toEqual({ products: [{ name: "a" }] });
  });

  it("starts without products when the gateway is slower than the timeout", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let settled = false;
    const pending = loadRegistry(slow(REGISTRY_TIMEOUT_MS + 1_000, { products: [{ name: "a" }] }));
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(REGISTRY_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual(EMPTY);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("times out a gateway that never answers, even if fetch ignores the abort", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pending = loadRegistry(slow("hang", {}), 250);
    await vi.advanceTimersByTimeAsync(250);
    expect(await pending).toEqual(EMPTY);
  });

  it("aborts the request when it times out", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let signal: AbortSignal | undefined;
    const pending = loadRegistry(async (_input, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    }, 100);
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(signal?.aborted).toBe(true);
  });
});

describe("parsePublicRegistry", () => {
  it.each([null, 42, "", "zh-HK", "EN", "unsupported"])(
    "drops an unsupported default locale and keeps valid fields: %j",
    (defaultLocale) => {
      expect(parsePublicRegistry({ products: [], defaultLocale, home: "/alpha" })).toEqual({
        products: [],
        home: "/alpha",
      });
    },
  );

  it("keeps valid runtime settings and drops malformed fields", () => {
    expect(
      parsePublicRegistry({
        products: [],
        services: {
          auth: "/auth",
          external: "https://upstream.invalid",
          relative: "product",
          query: "/api?x=1",
          fragment: "/api#x",
        },
        telemetry: {
          sentry: {
            dsn: "https://telemetry.invalid/123",
            tracesSampleRate: 0.25,
            environment: "",
            release: "shell-test",
            privateField: "ignore",
          },
          unknown: true,
        },
      }),
    ).toEqual({
      products: [],
      services: { auth: "/auth" },
      telemetry: { sentry: { tracesSampleRate: 0.25, release: "shell-test" } },
    });
  });

  it("drops entries whose name is not a safe product name, and repeats", () => {
    expect(
      parsePublicRegistry({
        products: [
          { name: "motion" },
          { name: "../admin" },
          { name: "Motion" },
          { name: "a/b" },
          { name: "motion" },
          { name: "game" },
        ],
      }),
    ).toEqual({ products: [{ name: "motion" }, { name: "game" }] });
  });

  it("drops entries under a reserved name, as the gateway refuses them", () => {
    // The shell's own paths (/assets, /settings) and the gateway's (/api, /healthz) must never
    // become product routes, even from a payload the gateway would not have served.
    const reserved = [...RESERVED_PRODUCT_NAMES.keys()];
    expect(reserved).toEqual([
      "__od",
      "api",
      "healthz",
      "assets",
      "settings",
      "shell",
      "common",
      "auth",
      "mcp",
      "motion-api",
    ]);
    expect(
      parsePublicRegistry({
        products: [{ name: "motion" }, ...reserved.map((name) => ({ name })), { name: "apis" }],
        home: "/motion/explore",
      }),
    ).toEqual({ products: [{ name: "motion" }, { name: "apis" }], home: "/motion/explore" });
  });

  it("drops motion-api, a prefix the gateway passes through during the migration", () => {
    expect(
      parsePublicRegistry({
        products: [{ name: "motion-api", features: { a: true } }, { name: "motion" }],
      }),
    ).toEqual({ products: [{ name: "motion" }] });
  });

  it("keeps boolean features, an in-app home and valid links only", () => {
    expect(
      parsePublicRegistry({
        products: [
          { name: "motion", features: { a: true, b: "yes", c: false, d: null } },
          { name: "game", features: ["x"] },
        ],
        home: "//evil.example",
        links: { mcpSetup: "/motion/mcp-setup", bad: "javascript:alert(1)", ext: "https://x.y/z" },
      }),
    ).toEqual({
      products: [{ name: "motion", features: { a: true, c: false } }, { name: "game" }],
      links: { mcpSetup: "/motion/mcp-setup", ext: "https://x.y/z" },
    });
  });

  it("keeps the links the gateway accepts: in-app paths and https URLs", () => {
    const links = {
      path: "/motion/mcp-setup",
      https: "https://open-design.ai/pricing",
      protocolRelative: "//evil.example",
      backslash: "/\\evil.example",
      http: "http://x",
      noHost: "https:///x",
      script: "javascript:x",
      number: 1,
    };
    expect(parsePublicRegistry({ products: [], links })).toEqual({
      products: [],
      links: { path: "/motion/mcp-setup", https: "https://open-design.ai/pricing" },
    });
  });

  it("drops features that are not a map of booleans, and keeps a repeated name's first entry", () => {
    expect(
      parsePublicRegistry({
        products: [
          { name: "motion", features: { a: true } },
          { name: "motion", features: { b: true } },
          { name: "game", features: "arcade" },
          { name: "constructor", features: {} },
          { name: "hidden", features: { __proto__: { a: true }, "": 1 } },
        ],
      }),
    ).toEqual({
      products: [
        { name: "motion", features: { a: true } },
        { name: "game" },
        { name: "constructor" },
        { name: "hidden" },
      ],
    });
  });
});
