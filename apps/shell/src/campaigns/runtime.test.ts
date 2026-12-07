// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { createPersistence } from "../storage/persistence.ts";
import { createCampaignRuntime } from "./runtime.ts";
import { createCampaignSource } from "./source.ts";

const start = "2026-12-05T08:00:00Z";
const heroStart = "2026-12-05T08:00:03Z";
const end = "2026-12-05T08:00:09Z";
const slot = "alpha:explore.hero";
const campaign = {
  id: "winter",
  revision: 1,
  window: { startsAt: start, endsAt: end },
  audience: { products: ["alpha"], paths: ["/alpha/explore"], modes: ["web"] },
  countdown: { mode: "rolling", cycle: "PT12H", anchor: start, capAtEnd: true },
  copy: {
    default: "en",
    messages: {
      en: { "hero.title": "Winter", "hero.cta": "Explore" },
      "zh-CN": { "hero.title": "Hans" },
      "zh-TW": { "hero.title": "Hant" },
    },
  },
  placements: {
    "shell.banner": { priority: 10 },
    [slot]: { startsAt: heroStart, priority: 10, cta: { kind: "pricing", medium: "hero" } },
    "beta:explore.hero": { priority: 100 },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("lists active product placements and reports the Hero boundary, locale and expiry", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.parse(start) - 1000));
  vi.stubGlobal("fetch", async () =>
    Response.json({
      schemaVersion: 1,
      campaigns: [
        campaign,
        {
          ...campaign,
          id: "second",
          placements: { [slot]: { startsAt: heroStart, priority: 1 } },
        },
      ],
    }),
  );
  const source = createCampaignSource();
  let locale = "en";
  let path = "/alpha/explore";
  const listeners = new Set<() => void>();
  let host: ReturnType<typeof createProductBridge> | undefined;
  const runtime = createCampaignRuntime({
    source,
    storage: createPersistence().shell,
    previewEnabled: false,
    context: () => ({
      href: path,
      path,
      product: "alpha",
      mode: "web",
      state: "signed-out",
      locale,
    }),
    subscribeContext(listener) {
      listeners.add(listener);
      return [() => listeners.delete(listener)];
    },
    changed() {
      host?.emit("campaigns@1", "changed", null);
    },
    track() {},
  });
  const pricing = "https://pricing.example.test/plans/annual?source=studio";
  const mounted = createProductBridge("alpha", [runtime.provider("alpha", { pricing })]);
  host = mounted;
  const changed = vi.fn<(payload: unknown) => void>();
  const unsubscribe = mounted.bridge.subscribe("campaigns@1", "changed", changed);
  const stop = runtime.start();
  const list = (placement?: string) =>
    mounted.bridge.invoke("campaigns@1", "list", placement === undefined ? {} : { placement });
  const empty = expect.objectContaining({
    ok: true,
    data: expect.objectContaining({ placements: [] }),
  });
  try {
    await source.refresh();
    await expect(list()).resolves.toEqual(empty);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(list(slot)).resolves.toEqual(empty);
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(changed).toHaveBeenCalledExactlyOnceWith(null);
    await expect(list()).resolves.toMatchObject({
      ok: true,
      data: {
        placements: [
          {
            campaignId: "winter",
            placement: slot,
            startsAt: "2026-12-05T08:00:03.000Z",
            endsAt: "2026-12-05T08:00:09.000Z",
            countdownEndsAt: "2026-12-05T08:00:09.000Z",
            copy: { "hero.title": "Winter", "hero.cta": "Explore" },
            cta: { kind: "pricing", medium: "hero" },
            href: pricing,
          },
        ],
      },
    });
    await expect(list("beta:explore.hero")).resolves.toEqual(empty);
    await expect(list("shell.banner")).resolves.toEqual(empty);
    await expect(
      mounted.bridge.invoke("campaigns@1", "list", { placement: 4 }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    changed.mockClear();
    locale = "zh-HK";
    for (const listener of listeners) listener();
    expect(changed).toHaveBeenCalledExactlyOnceWith(null);
    await expect(list(slot)).resolves.toMatchObject({
      ok: true,
      data: { placements: [{ copy: { "hero.title": "Hant", "hero.cta": "Explore" } }] },
    });
    changed.mockClear();
    path = "/alpha/explore-other";
    for (const listener of listeners) listener();
    expect(changed).toHaveBeenCalledExactlyOnceWith(null);
    await expect(list()).resolves.toEqual(empty);
    path = "/alpha/explore";
    for (const listener of listeners) listener();
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(6000);
    expect(changed).toHaveBeenCalledExactlyOnceWith(null);
    await expect(list()).resolves.toEqual(empty);
  } finally {
    unsubscribe();
    stop();
    mounted.close();
  }
});

it.each([0, 59_000])(
  "keeps the minute countdown and refresh aligned at startup age %i ms",
  async (inlineAge) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(start));
    const entry = {
      ...campaign,
      window: { startsAt: start, endsAt: "2026-12-05T10:00:00Z" },
      placements: { ...campaign.placements, [slot]: { priority: 10 } },
      copy: {
        default: "en",
        messages: {
          en: {
            "banner.title": "Winter",
            "countdown.template": "Ends in {hours}:{minutes}",
            "hero.title": "{seconds} seconds left",
          },
        },
      },
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ schemaVersion: 1, campaigns: [entry] }),
    );
    vi.stubGlobal("fetch", fetch);
    const receivedAt = performance.now();
    await vi.advanceTimersByTimeAsync(inlineAge);
    const source = createCampaignSource(
      inlineAge
        ? {
            document: JSON.stringify({ schemaVersion: 1, serverTime: start, campaigns: [entry] }),
            receivedAt,
          }
        : undefined,
    );
    const runtime = createCampaignRuntime({
      source,
      storage: createPersistence().shell,
      previewEnabled: false,
      context: () => ({
        href: "/alpha/explore",
        path: "/alpha/explore",
        product: "alpha",
        mode: "web",
        state: "signed-out",
        locale: "en",
      }),
      subscribeContext: () => [],
      changed() {},
      track() {},
    });
    const stop = runtime.start();
    try {
      await source.refresh();
      const view = runtime.snapshot()["shell.banner"];
      expect(view).toBeDefined();
      expect(fetch).toHaveBeenCalledTimes(inlineAge ? 0 : 1);
      await vi.advanceTimersByTimeAsync(59_999 - inlineAge);
      expect(runtime.snapshot()["shell.banner"]).toBe(view);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(inlineAge ? 1 : 2);
      expect(runtime.snapshot()["shell.banner"]?.now).toBe(Date.parse(start) + 60_000);
    } finally {
      stop();
    }
  },
);
