import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInAppPath } from "@opendesignai/contracts";
import { afterEach, expect, it, vi } from "vitest";
import {
  CAMPAIGNS_PATH,
  CAMPAIGNS_SCRIPT_ID,
  readCampaignDocument,
} from "../../../registry/campaign-schema.ts";
import { createGateway } from "./app.ts";

const start = Date.parse("2026-12-05T09:00:00Z");
const endsAt = "2026-12-12T00:00:00+08:00";
const campaign = {
  id: "winter",
  revision: 1,
  secretSetting: "discard",
  window: { startsAt: "2026-11-21T18:00:00+08:00", endsAt },
  copy: { default: "en", messages: { en: { "banner.title": "**Winter** {hours}" } } },
  audience: { modes: ["web"], paths: ["/alpha/"] },
  attribution: { entrySource: "openmotion_manage_subscription", password: "discard" },
  placements: {
    "shell.banner": {
      priority: 10,
      dismiss: "local-day",
      cta: { kind: "pricing", medium: "banner", internal: true },
    },
    "shell.future": { private: true },
    "alpha:explore.hero": { startsAt: "2026-11-25T20:00:00+08:00" },
  },
};
const payload = (...campaigns: unknown[]) => ({ schemaVersion: 1, tag: "discard", campaigns });
const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

it("serves only public campaign fields with a clock, cache policy and conditional responses", async () => {
  const directory = await mkdtemp(join(tmpdir(), "od-campaigns-"));
  tempDirs.push(directory);
  const file = join(directory, "campaigns.json");
  const shell = join(directory, "shell");
  await mkdir(shell);
  await writeFile(
    join(shell, "index.html"),
    '<!doctype html><head><title>Shell</title></head><body><div id="root"></div></body>',
  );
  await writeFile(
    file,
    JSON.stringify({ ...payload(campaign), serverTime: "2000-01-01T00:00:00Z" }),
  );
  const app = createGateway({
    registry: { products: [] },
    shellDir: shell,
    campaignsPath: file,
    campaignClock: () => start,
  });
  const response = await app.request(CAMPAIGNS_PATH, { headers: { Accept: "text/html" } });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  expect(response.headers.get("date")).toBe(new Date(start).toUTCString());
  const etag = response.headers.get("etag")!;
  expect(etag).toMatch(/^W\//u);
  const body = await response.json();
  expect(body).toEqual({
    schemaVersion: 1,
    campaigns: [
      {
        id: campaign.id,
        revision: 1,
        window: campaign.window,
        audience: { ...campaign.audience, products: [], signedIn: "any" },
        attribution: { entrySource: "openmotion_manage_subscription" },
        copy: campaign.copy,
        placements: {
          "shell.banner": {
            priority: 10,
            dismiss: "local-day",
            cta: { kind: "pricing", medium: "banner" },
          },
          "alpha:explore.hero": campaign.placements["alpha:explore.hero"],
        },
      },
    ],
  });
  const page = await app.request("/");
  const html = await page.text();
  const inline = html.split(`<script type="application/json" id="${CAMPAIGNS_SCRIPT_ID}">`)[1];
  const { serverTime, ...inlineDocument } = JSON.parse(inline!.split("</script>")[0]!) as Record<
    string,
    unknown
  >;
  expect(inlineDocument).toEqual(body);
  expect(serverTime).toBe(new Date(start).toISOString());
  expect(page.headers.get("cache-control")).toBe("no-store");
  const cached = await app.request(CAMPAIGNS_PATH, {
    headers: { "If-None-Match": `"other", ${etag.slice(2)}` },
  });
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe("");
  expect(cached.headers.get("etag")).toBe(etag);
  expect((await app.request("/__od/missing", { headers: { Accept: "text/html" } })).status).toBe(
    404,
  );
});

it("reloads the file on the same gateway and keeps the last valid response on errors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "od-campaigns-"));
  tempDirs.push(directory);
  const file = join(directory, "campaigns.json");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let now = start;
  const app = createGateway({
    registry: { products: [] },
    campaignsPath: file,
    campaignClock: () => now,
  });
  const get = () => app.request(CAMPAIGNS_PATH);
  const empty = await get();
  expect(await empty.json()).toMatchObject({ campaigns: [] });
  await writeFile(file, JSON.stringify(payload(campaign)));
  now += 60_000;
  const first = await get();
  const firstTag = first.headers.get("etag");
  const extended = "2026-12-13T00:00:00+08:00";
  await writeFile(
    file,
    JSON.stringify(
      payload({ ...campaign, revision: 2, window: { ...campaign.window, endsAt: extended } }),
    ),
  );
  expect((await get()).headers.get("etag")).toBe(firstTag);
  now += 60_000;
  const [updated, concurrent] = await Promise.all([get(), get()]);
  const tag = updated.headers.get("etag");
  expect(tag).not.toBe(firstTag);
  expect(concurrent.headers.get("etag")).toBe(tag);
  expect(await updated.json()).toMatchObject({
    campaigns: [{ revision: 2, window: { endsAt: extended } }],
  });
  await writeFile(
    file,
    JSON.stringify(payload({ ...campaign, window: { ...campaign.window, endsAt: "2026-12-13" } })),
  );
  now += 60_000;
  const fallback = await get();
  expect(fallback.headers.get("etag")).toBe(tag);
  expect(fallback.headers.get("date")).toBe(new Date(now).toUTCString());
  expect(await fallback.json()).toMatchObject({
    campaigns: [{ revision: 2 }],
  });
  expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("campaigns[0].window.endsAt"));
});

it.each([
  ["an imaginary date", { window: { ...campaign.window, startsAt: "2026-11-31T15:00:00Z" } }],
  ["an inverted window", { window: { startsAt: endsAt, endsAt } }],
  ["an unregistered entry source", { attribution: { entrySource: "invented" } }],
  [
    "embedded HTML",
    { copy: { default: "en", messages: { en: { "banner.title": "**<b>Winter</b>**" } } } },
  ],
  [
    "an unknown template placeholder",
    { copy: { default: "en", messages: { en: { "banner.title": "{weeks}" } } } },
  ],
  [
    "a video on an unapproved origin",
    {
      placements: {
        "shell.modal": { media: [{ kind: "video", src: "https://example.test/winter.mp4" }] },
      },
    },
  ],
  [
    "an external path CTA",
    {
      placements: {
        "shell.banner": { cta: { kind: "path", medium: "banner", to: "//example.test" } },
      },
    },
  ],
  [
    "a complete billing URL",
    {
      placements: {
        "shell.banner": { cta: { kind: "pricing", medium: "banner", to: "/pricing" } },
      },
    },
  ],
  ["a calendar month countdown", { countdown: { mode: "rolling", cycle: "P1M", anchor: endsAt } }],
])("rejects %s through the publication validator", (_, invalid) => {
  expect(() => readCampaignDocument(payload({ ...campaign, ...invalid }), isInAppPath)).toThrow(
    /must be/u,
  );
});

it("replaces identical cached campaigns across releases and revalidates within a release", async () => {
  const directory = await mkdtemp(join(tmpdir(), "od-campaigns-"));
  tempDirs.push(directory);
  const campaignsPath = join(directory, "campaigns.json");
  await writeFile(campaignsPath, JSON.stringify(payload(campaign)));
  const read = (releaseId: string, tag = "") =>
    createGateway({ registry: { products: [] }, campaignsPath, releaseId }).request(
      CAMPAIGNS_PATH,
      {
        headers: { "If-None-Match": tag },
      },
    );
  const previous = await read("previous");
  const current = await read("current", previous.headers.get("etag")!);
  expect(current.status).toBe(200);
  expect(current.headers.get("x-od-release")).toBe("current");
  expect(await current.text()).toBe(await previous.text());
  const tag = current.headers.get("etag")!;
  expect(tag).not.toBe(previous.headers.get("etag"));
  const cached = await read("current", tag);
  expect(cached.status).toBe(304);
  expect(cached.headers.get("x-od-release")).toBe("current");
});
