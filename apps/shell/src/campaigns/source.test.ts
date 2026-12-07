import { afterEach, expect, it, vi } from "vitest";
import { CAMPAIGNS_TTL_MS } from "../../../../registry/campaign-schema.ts";
import { createCampaignSource } from "./source.ts";

const at = "2026-12-05T09:00:00Z";
const campaign = {
  id: "winter",
  revision: 1,
  window: { startsAt: "2026-12-05T08:00:00Z", endsAt: "2026-12-05T10:00:00Z" },
  copy: { default: "en", messages: { en: { "banner.title": "Winter" } } },
  placements: { "shell.banner": { dismiss: "local-day" } },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("starts with the inline campaigns without waiting for a fetch and still refreshes at the TTL", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ schemaVersion: 1, campaigns: [] }),
  );
  vi.stubGlobal("fetch", fetch);
  const source = createCampaignSource({
    document: JSON.stringify({ schemaVersion: 1, serverTime: at, campaigns: [campaign] }),
    receivedAt: performance.now(),
  });
  const notify = vi.fn<() => void>();
  source.subscribe(notify);
  expect(new Date(source.now()).toISOString()).toBe("2026-12-05T09:00:00.000Z");
  expect(source.read()).toMatchObject([campaign]);
  await source.refresh();
  expect(fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(CAMPAIGNS_TTL_MS);
  await source.refresh();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(source.read()).toEqual([]);
});

it("counts elapsed navigation time towards campaign expiry and refresh", async () => {
  vi.useFakeTimers();
  const receivedAt = performance.now();
  await vi.advanceTimersByTimeAsync(CAMPAIGNS_TTL_MS);
  const endsAt = new Date(campaign.window.endsAt);
  const serverTime = new Date(endsAt.getTime() - 2000).toISOString();
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ schemaVersion: 1, campaigns: [] }),
  );
  vi.stubGlobal("fetch", fetch);
  const source = createCampaignSource({
    document: JSON.stringify({ schemaVersion: 1, serverTime, campaigns: [campaign] }),
    receivedAt,
  });
  expect(source.now()).toBe(endsAt.getTime() + 58_000);
  await source.refresh();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  "{",
  '{"schemaVersion":2,"campaigns":[]}',
  JSON.stringify({ schemaVersion: 1, campaigns: [campaign] }),
  JSON.stringify({
    schemaVersion: 1,
    serverTime: at,
    campaigns: [{ id: campaign.id, window: campaign.window }],
  }),
])("fetches campaigns when the inline document is invalid (%s)", async (inline) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ schemaVersion: 1, campaigns: [campaign] }),
  );
  vi.stubGlobal("fetch", fetch);
  const source = createCampaignSource({ document: inline, receivedAt: performance.now() });
  await source.refresh();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(source.read()).toMatchObject([campaign]);
});

it("keeps the last validated document and clock if a refresh is invalid", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
  let document: unknown = campaign;
  const send = vi.fn<typeof fetch>(async () =>
    Response.json(
      {
        schemaVersion: 1,
        serverTime: at,
        campaigns: [document],
      },
      { headers: { Date: new Date("2026-12-02T09:00:00Z").toUTCString() } },
    ),
  );
  vi.stubGlobal("fetch", send);
  const source = createCampaignSource();
  const notify = vi.fn<() => void>();
  const off = source.subscribe(notify);
  await source.refresh();
  expect(new Date(source.now()).toISOString()).toBe("2026-12-05T09:00:00.000Z");
  expect(source.read()).toMatchObject([campaign]);
  expect(notify).toHaveBeenCalledTimes(1);

  document = { ...campaign, window: { ...campaign.window, endsAt: "missing timezone" } };
  await vi.advanceTimersByTimeAsync(60_000);
  await source.refresh();
  expect(source.read()).toMatchObject([campaign]);
  expect(new Date(source.now()).toISOString()).toBe("2026-12-05T09:01:00.000Z");
  expect(notify).toHaveBeenCalledTimes(1);

  document = { id: campaign.id, window: campaign.window };
  await vi.advanceTimersByTimeAsync(60_000);
  await source.refresh();
  expect(send).toHaveBeenCalledTimes(3);
  expect(source.read()).toMatchObject([campaign]);
  expect(notify).toHaveBeenCalledTimes(1);
  off();
});
