import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { MOTION_PRODUCT } from "../../registry/motion-delivery.ts";
import { productBasePath } from "@opendesignai/contracts";
import { GAME_PRODUCT, gamePageTarget } from "../../registry/game-routing.ts";
import { GAME_FIXTURE_FEATURE } from "../../registry/game-fixture.ts";

interface Entry {
  path: string;
  owner: "game" | "motion" | "standalone";
  status: 200 | 301;
  location?: string;
  via?: "gateway" | "motion";
  target: string;
  marker: string;
}

interface Contract {
  mode: "platform" | "standalone";
  artifact: "fixture" | "real";
  home: string;
  root: string;
  entries: Entry[];
}

function requireEntry(valid: boolean): asserts valid {
  if (!valid) throw new Error("Invalid or incomplete approved Game entry manifest");
}

export function gameContract(mode: string | undefined, file: string | undefined) {
  if (mode === undefined && file === undefined) return;
  requireEntry(Boolean(file) && (mode === "platform" || mode === "standalone"));
  const contract = JSON.parse(readFileSync(file!, "utf8")) as Contract;
  const { artifact, home, root, entries } = contract;
  const hosted = mode === "platform";
  requireEntry(contract.mode === mode && Array.isArray(entries));
  requireEntry(artifact === "real" || (hosted && artifact === "fixture"));
  requireEntry(
    hosted ? root === productBasePath(GAME_PRODUCT) : root === "/game" || root === "/game/app",
  );
  requireEntry(home === "/motion/explore" || (hosted && home === root));
  const paths = new Set<string>();
  let deep = false;
  for (const { path, owner, status, location, via, target, marker } of entries) {
    requireEntry(
      typeof path === "string" &&
        !paths.has(path) &&
        !/\/(?:login|logout|callback)(?:\/|$)/iu.test(path),
    );
    requireEntry(status === 301 ? via === "gateway" || via === MOTION_PRODUCT : via === undefined);
    paths.add(path);
    requireEntry(
      typeof marker === "string" && /^(?:[.#][\w-]+|\[data-testid="[\w-]+"\])$/u.test(marker),
    );
    const destination = hosted && gamePageTarget(path, root);
    if (destination) {
      requireEntry(owner === GAME_PRODUCT && target === destination);
      if (status === 301) {
        requireEntry(
          (path === "/game" || path.startsWith("/game/")) &&
            location === root + path.slice("/game".length),
        );
      } else requireEntry(status === 200 && location === undefined);
      if (path === destination && path.startsWith(root + "/") && path.length > root.length + 1)
        deep = true;
      continue;
    }
    if (!hosted && (path === root || path.startsWith(root + "/"))) {
      const suffix = path.slice(root.length);
      requireEntry(/^(?:\/[\w-]+)*\/?$/u.test(suffix));
      requireEntry(owner === "standalone" && target === path);
      requireEntry(status === 200 && location === undefined);
      if (suffix.length > 1) deep = true;
      continue;
    }
    const alias = /^(\/game|\/studios\/game|\/motion\/studios\/game)((?:\/[\w-]+)*)$/u.exec(path);
    requireEntry(hosted && owner === MOTION_PRODUCT && alias !== null);
    const suffix = alias[2]!;
    requireEntry(target === "/motion/studios/game" + suffix);
    if (alias[1] === "/game") {
      requireEntry(status === 301 && location === "/studios/game" + suffix);
    } else {
      requireEntry(status === 200 && location === undefined);
    }
  }
  requireEntry(deep && paths.has(root));
  if (hosted) {
    for (const path of ["/game", "/game/app", "/motion/studios/game"])
      requireEntry(paths.has(path));
  }
  return contract;
}

export function checkEntryRegistry(
  contract: Contract | undefined,
  registry: { products: { name: string; features?: Record<string, boolean> }[]; home: string },
) {
  expect(registry.home).toBe(contract?.home ?? "/motion/explore");
  const game = registry.products.find(({ name }) => name === GAME_PRODUCT);
  if (contract?.mode === "platform") {
    expect(game).toBeDefined();
    expect(game?.features?.[GAME_FIXTURE_FEATURE] === true).toBe(contract.artifact === "fixture");
  }
  if (contract?.mode === "standalone") expect(game).toBeUndefined();
}

export const gameSearch = "?t=1&t=2&next=%2F";
const fragment = "#bookmark";

export function checkEntryResponse(
  entry: Entry,
  status: number,
  headers: Record<string, string>,
  digest: string,
) {
  expect(status, entry.path).toBe(entry.status);
  expect(headers["cf-cache-status"], entry.path).not.toBe("HIT");
  const shell = entry.owner !== "standalone" && entry.status === 200;
  expect(headers["x-od-release"], entry.path).toBe(
    shell || entry.via === "gateway" ? digest : undefined,
  );
  if (shell) expect(headers["cache-control"], entry.path).toContain("no-store");
  if (entry.location) expect(headers.location, entry.path).toBe(entry.location + gameSearch);
}

export async function visitEntry(page: Page, origin: string, entry: Entry, digest: string) {
  await page.goto("about:blank");
  const query = gameSearch + fragment;
  const finalDocument = entry.location
    ? page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          response.url() === origin + entry.location + gameSearch,
      )
    : undefined;
  const [first, redirected] = await Promise.all([page.goto(entry.path + query), finalDocument]);
  const navigation = redirected ?? first;
  expect(navigation?.status(), entry.path).toBe(200);
  const headers = navigation!.headers();
  const shell = entry.owner !== "standalone";
  expect(headers["x-od-release"], entry.path).toBe(shell ? digest : undefined);
  expect(headers["cf-cache-status"], entry.path).not.toBe("HIT");
  const release = page.locator('meta[name="od-release"]');
  const frame = page.locator(".od-frame");
  if (shell) {
    expect(headers["cache-control"], entry.path).toContain("no-store");
    await expect(frame).toBeVisible();
    await expect(release).toHaveAttribute("content", digest);
    const host = page.locator(
      `.od-product-host:not([hidden]):not([data-od-preparing]) [data-od-product=${entry.owner}]`,
    );
    await expect(host.locator(entry.marker)).toBeVisible();
    await expect(page.getByTestId("product-notice")).toHaveCount(0);
  } else {
    await expect(frame).toHaveCount(0);
    await expect(release).toHaveCount(0);
    await expect(page.locator(entry.marker)).toBeVisible();
  }
  await expect(page).toHaveURL(origin + entry.target + query);
}

export function redirectDocument(url: URL, preserveFragment: boolean) {
  const target = JSON.stringify(url.href).replaceAll("<", "\\u003c");
  const inherit = !preserveFragment || url.href.includes("#") ? "" : " + location.hash";
  return `<!doctype html><script>location.replace(${target}${inherit})</script>`;
}
