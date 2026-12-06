import { afterEach, expect, it, vi } from "vitest";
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
