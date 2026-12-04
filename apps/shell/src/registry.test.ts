import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_REGISTRY,
  REGISTRY_TIMEOUT_MS,
  loadRegistry,
  parsePublicRegistry,
} from "./registry.ts";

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
      products: [{ name: "motion" }],
      productFeatures: { motion: { diskless: true } },
      home: "/motion/explore",
      links: { mcpSetup: "/motion/mcp-setup" },
    };
    expect(await loadRegistry(respond(body))).toEqual(body);
  });

  it("falls back to an empty registry when the gateway fails", async () => {
    expect(await loadRegistry(respond({}, 502))).toEqual(EMPTY_REGISTRY);
    expect(
      await loadRegistry(async () => {
        throw new Error("offline");
      }),
    ).toEqual(EMPTY_REGISTRY);
  });

  it("falls back to an empty registry when the payload has the wrong shape", async () => {
    expect(await loadRegistry(respond({ products: [{ title: "motion" }] }))).toEqual(
      EMPTY_REGISTRY,
    );
    expect(await loadRegistry(respond("motion"))).toEqual(EMPTY_REGISTRY);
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
    expect(await pending).toEqual(EMPTY_REGISTRY);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("times out a gateway that never answers, even if fetch ignores the abort", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pending = loadRegistry(slow("hang", {}), 250);
    await vi.advanceTimersByTimeAsync(250);
    expect(await pending).toEqual(EMPTY_REGISTRY);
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

  it("keeps boolean features of listed products, an in-app home and valid links only", () => {
    expect(
      parsePublicRegistry({
        products: [{ name: "motion" }, { name: "game" }],
        productFeatures: {
          motion: { a: true, b: "yes", c: false, d: null },
          game: ["x"],
          hidden: { a: true },
        },
        home: "//evil.example",
        links: { mcpSetup: "/motion/mcp-setup", bad: "javascript:alert(1)", ext: "https://x.y/z" },
      }),
    ).toEqual({
      products: [{ name: "motion" }, { name: "game" }],
      productFeatures: { motion: { a: true, c: false } },
      links: { mcpSetup: "/motion/mcp-setup", ext: "https://x.y/z" },
    });
  });

  it("ignores switches that are not a map of product names", () => {
    expect(
      parsePublicRegistry({ products: [{ name: "motion" }], productFeatures: [{ a: true }] }),
    ).toEqual({ products: [{ name: "motion" }] });
    expect(
      parsePublicRegistry({
        products: [{ name: "constructor" }],
        productFeatures: {},
      }),
    ).toEqual({ products: [{ name: "constructor" }] });
  });
});
