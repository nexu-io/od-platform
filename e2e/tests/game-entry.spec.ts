import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
  checkEntryRegistry,
  checkEntryResponse,
  gameContract,
  gameSearch,
  redirectDocument,
  visitEntry,
} from "../rehearsal/game-entry.ts";

const root = "/studios/game";
const target = "/motion/studios/game";
const hosted = {
  mode: "platform",
  artifact: "fixture",
  home: root,
  root,
  entries: [
    ...[root, root + "/editor/test"].map((path) => ({
      path,
      owner: "game",
      status: 200,
      target: path,
      marker: '[data-testid="game-test-fixture"]',
    })),
    {
      path: "/game/old-id",
      owner: "motion",
      status: 301,
      via: "motion",
      location: "/studios/game/old-id",
      target: target + "/old-id",
      marker: ".studio",
    },
    ...["/game", "/game/app"].map((path) => ({
      path,
      owner: "game",
      status: 200,
      target: root,
      marker: '[data-testid="game-test-fixture"]',
    })),
    { path: target, owner: "motion", status: 200, target, marker: ".studio" },
  ],
};
const standalone = {
  mode: "standalone",
  artifact: "real",
  home: "/motion/explore",
  root: "/game",
  entries: ["/game", "/game/play/example"].map((path) => ({
    path,
    owner: "standalone",
    status: 200,
    target: path,
    marker: "#ready",
  })),
};

function load(manifest: typeof hosted | typeof standalone) {
  const file = test.info().outputPath("approved.json");
  writeFileSync(file, JSON.stringify(manifest));
  return gameContract(manifest.mode, file)!;
}

test("rejects missing samples, conflicting ownership, unapproved aliases and marker gaps", () => {
  expect(gameContract(undefined, undefined)).toBeUndefined();
  expect(() => gameContract("platform", undefined)).toThrow();
  const entries = hosted.entries;
  for (const invalid of [
    entries.slice(1),
    entries.filter((_, i) => i !== 1),
    entries.slice(0, -1),
    [...entries, entries[0]!],
    [...entries, { ...entries[0]!, path: "/unknown" }],
    [{ ...entries[0]!, owner: "motion" }, ...entries.slice(1)],
    [{ ...entries[0]!, marker: "" }, ...entries.slice(1)],
  ])
    expect(() => load({ ...hosted, entries: invalid })).toThrow();
});

const redirected = (location: string) =>
  load({
    ...hosted,
    entries: hosted.entries.map((entry) =>
      entry.path === "/game" ? { ...entry, status: 301, via: "motion", location } : entry,
    ),
  });

test("accepts the exact direct Motion 301 to Game while ingress still owns the alias", () => {
  const entry = redirected(root).entries.find((candidate) => candidate.path === "/game")!;
  checkEntryResponse(entry, 301, { location: root + gameSearch }, "current");
  expect(() => redirected("/game")).toThrow();
  expect(() => redirected("/motion/studios/game")).toThrow();
});

test("checks the approved fixture home, artifact, release and exact legacy redirect", () => {
  const contract = load(hosted);
  const registry = {
    home: root,
    products: [{ name: "game", features: { platformGameFixture: true } }],
  };
  checkEntryRegistry(contract, registry);
  expect(() => checkEntryRegistry({ ...contract, artifact: "real" }, registry)).toThrow();
  expect(() => checkEntryRegistry(contract, { ...registry, home: "/motion/explore" })).toThrow();
  const headers = { "cache-control": "no-store", "x-od-release": "current" };
  checkEntryResponse(contract.entries[0]!, 200, headers, "current");
  expect(() => checkEntryResponse(contract.entries[0]!, 200, headers, "other")).toThrow();
  const legacy = contract.entries[2]!;
  const redirect = { location: "/studios/game/old-id" + gameSearch };
  checkEntryResponse(legacy, 301, redirect, "current");
  const proxied = { ...legacy, via: "gateway" as const };
  checkEntryResponse(proxied, 301, { ...redirect, "x-od-release": "current" }, "current");
  expect(() => checkEntryResponse(proxied, 301, redirect, "current")).toThrow();
  expect(() =>
    checkEntryResponse(legacy, 301, { ...redirect, "x-od-release": "current" }, "current"),
  ).toThrow();
  expect(() =>
    checkEntryResponse(legacy, 301, { location: "/studios/game?t=2" }, "current"),
  ).toThrow();
});

test("keeps duplicate query keys and fragments on both owners and standalone", async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  for (const contract of [load(hosted), load(standalone)]) {
    for (const entry of contract.entries) {
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (entry.location && url.pathname === entry.path) {
          return route.fulfill({
            contentType: "text/html",
            body: redirectDocument(new URL(entry.location + url.search, origin), true),
          });
        }
        if (entry.owner === "standalone")
          return route.fulfill({ contentType: "text/html", body: '<main id="ready">Ready</main>' });
        return route.fulfill({
          contentType: "text/html",
          headers: { "x-od-release": "current", "cache-control": "no-store" },
          body: `<meta name="od-release" content="current">
          <div class="od-frame"><div class="od-product-host"><div data-od-product="${entry.owner}">
          <main data-testid="game-test-fixture" class="studio">Ready</main>
          </div></div></div>
          <script>history.replaceState(null, "", "${entry.target}" + location.search + location.hash)</script>`,
        });
      });
      await visitEntry(page, origin, entry, "current");
      await page.unrouteAll();
    }
  }
});
