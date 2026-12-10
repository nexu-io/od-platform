import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { FEATURE_PROBE_PATH } from "../../registry/feature-probe.ts";
import { rehearsal } from "../env.ts";
import { motionPaths } from "../motion-smoke/motion-api.ts";
import { openEventStream, openMcpProbe } from "./rehearsal-protocol.ts";

const { digest, phase } = rehearsal;
const root = fileURLToPath(new URL("../../", import.meta.url));
const matrix = [
  [motionPaths.ready, 200],
  [motionPaths.tracking, 200],
  ["/auth/me", 401],
  ["/oauth/authorize", 400],
  ["/.well-known/oauth-protected-resource", 200],
  ["/mcp-ui", 404],
  ["/connect", 404],
  ["/design-system", 200],
  ["/editor-assets", 404],
  ["/guide-assets", 404],
  ["/web", 404],
  ["/icons/timeline", 404],
  ["/mcp", 401],
  ["/__hyperframes_config", 200],
  ["/install.md", 200],
  ["/favicon.svg", 200],
  ["/preview-browser-export.js", 200],
] as const;

const legacyPrefixes = [
  "404",
  "agent",
  "assets",
  "audio",
  "brand-kit",
  "cinema",
  "create",
  "design",
  "editor",
  "explore",
  "game",
  "mcp-setup",
  "model-hub",
  "models",
  "motion",
  "scenarios",
  "settings",
  "skills",
  "sound",
  "studios",
  "super-agent",
  "templates",
];

async function get(request: APIRequestContext, path: string, headers: Record<string, string> = {}) {
  try {
    return await request.get(path, { headers, maxRedirects: 0, timeout: 20_000 });
  } catch {
    throw new Error("Rehearsal HTTP read timed out or failed");
  }
}

const hash = (body: Buffer) => createHash("sha256").update(body).digest("hex");

async function documentRelease(request: APIRequestContext, path = "/") {
  const response = await get(request, path);
  expect(response.status()).toBe(200);
  expect(response.headers()["x-od-release"]).toBe(digest);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["cf-cache-status"]).not.toBe("HIT");
  const html = await response.text();
  expect(html).toContain(`name="od-release" content="${digest}"`);
  return html;
}

test.beforeEach(() => {
  expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(["split", "legacy"]).toContain(phase);
  expect([undefined, "platform", "standalone"]).toContain(rehearsal.gameMode);
  const url = new URL(rehearsal.baseURL!);
  expect(url.protocol).toBe("https:");
  expect(url.href === url.origin + "/").toBe(true);
  expect(
    ["gr-a.powerformer.net", "apps-test.powerformer.net", "apps-staging.open-design.ai"].includes(
      url.hostname,
    ),
  ).toBe(true);
  if (rehearsal.gameMode) {
    expect(["apps-test.powerformer.net", "apps-staging.open-design.ai"]).toContain(url.hostname);
    if (rehearsal.gameMode === "platform") expect(phase).toBe("split");
  } else {
    expect(Boolean(rehearsal.gameDeepLink || rehearsal.gameReadySelector)).toBe(false);
  }
  if (rehearsal.qaFixtures) {
    expect(url.hostname).toBe("apps-test.powerformer.net");
    expect(phase).toBe("split");
  }
  if (rehearsal.strict) {
    if (phase === "split" && url.hostname === "apps-test.powerformer.net") {
      expect(Boolean(rehearsal.qaFixtures)).toBe(true);
    }
    expect(Boolean(rehearsal.authState && rehearsal.projectId)).toBe(true);
    if (phase === "split") {
      expect(
        Boolean(
          rehearsal.originURL &&
          rehearsal.archiveManifest &&
          rehearsal.archiveAsset &&
          rehearsal.trackingReadback &&
          rehearsal.trackingRunId &&
          rehearsal.trackingEnv,
        ),
      ).toBe(true);
    } else {
      expect(
        Boolean(rehearsal.splitSignal && rehearsal.cutbackSignal && rehearsal.mcpSessionFile),
      ).toBe(true);
    }
  }
});

test("rehearsal has an explicit immutable image identity and phase", () => {
  expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
});

test("rehearsal original HTTP ownership and API error contract", async ({ request }) => {
  test.skip(phase !== "split");
  await documentRelease(request);
  for (const [path, status] of matrix) {
    const response = await get(request, path);
    expect.soft(response.status(), path).toBe(status);
    expect.soft(response.headers()["x-od-release"], path).toBeUndefined();
  }
  if (!rehearsal.gameMode) {
    const game = await get(request, "/game");
    expect.soft(game.status(), "/game").toBe(301);
    expect.soft(game.headers()["x-od-release"], "/game").toBeUndefined();
  }
  const unknown = await get(request, motionPaths.missing);
  expect(unknown.status()).toBe(404);
  expect(unknown.headers()["content-type"]).not.toContain("text/html");
  const registry = await get(request, "/__od/registry");
  expect(registry.status()).toBe(200);
  expect(registry.headers()["x-od-release"]).toBe(digest);
});

test("rehearsal OAuth discovery and anonymous MCP challenge bind to target origin", async ({
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const protectedPath = "/.well-known/oauth-protected-resource";
  for (const suffix of ["", "/mcp"]) {
    const resource = await get(request, protectedPath + suffix);
    expect(resource.status()).toBe(200);
    expect(await resource.json()).toMatchObject({
      resource: origin + "/mcp",
      authorization_servers: [origin],
    });
    const issuer = await get(request, "/.well-known/oauth-authorization-server" + suffix);
    expect(issuer.status()).toBe(200);
    expect(await issuer.json()).toMatchObject({
      issuer: origin,
      registration_endpoint: origin + "/oauth/register",
      token_endpoint: origin + "/oauth/token",
      authorization_endpoint: origin + "/oauth/authorize",
    });
  }
  const mcp = await request
    .get("/mcp", {
      headers: { Accept: "text/event-stream" },
      maxRedirects: 0,
    })
    .catch(() => {
      throw new Error("MCP challenge request failed");
    });
  expect(mcp.status()).toBe(401);
  expect(mcp.headers()["www-authenticate"]).toContain(origin + protectedPath + "/mcp");
});

test("rehearsal documents and immutable JS bytes agree across repeated reads", async ({
  request,
}) => {
  test.skip(phase !== "split");
  const html = await documentRelease(request);
  const paths = Array.from(
    new Set(
      Array.from(
        html.matchAll(/(?:src|href)="(\/assets\/[^"\s]+\.(?:js|css))"/gu),
        (match) => match[1]!,
      ),
    ),
  );
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths.slice(0, 6)) {
    const first = await get(request, path);
    const second = await get(request, path);
    expect(first.status(), path).toBe(200);
    expect(second.status(), path).toBe(200);
    expect(first.headers()["content-type"], path).toMatch(/javascript|text\/css/u);
    expect(first.headers()["cache-control"], path).toContain("immutable");
    expect(hash(await first.body()), path).toBe(hash(await second.body()));
  }
  await documentRelease(request);
});

test("rehearsal public source maps are not served for the observed release", async ({
  request,
}) => {
  test.skip(phase !== "split");
  const html = await documentRelease(request);
  const script = html.match(/src="(\/assets\/[\w.-]+\.js)"/u)?.[1];
  expect(Boolean(script)).toBe(true);
  const js = await get(request, script!);
  expect(js.status()).toBe(200);
  expect(js.headers()["content-type"]).toContain("javascript");
  for (let i = 0; i < 2; i++) {
    const map = await get(request, script! + ".map");
    expect(map.status()).toBe(404);
    expect(map.headers()["x-od-release"]).toBe(digest);
    expect(map.headers()["cache-control"]).toContain("no-store");
    expect(map.headers()["cf-cache-status"]).not.toBe("HIT");
  }
});

test("rehearsal missing asset cannot be cached at the edge", async ({ request }) => {
  test.skip(phase !== "split");
  for (let i = 0; i < 2; i++) {
    const response = await get(request, "/assets/missing-rehearsal-12345678.js");
    expect.soft(response.status()).toBe(404);
    expect.soft(response.headers()["cache-control"]).toContain("no-store");
    expect.soft(response.headers()["cf-cache-status"]).not.toBe("HIT");
  }
});

test("rehearsal archive-only asset matches prior manifest on the approved origin", async ({
  playwright,
}) => {
  test.skip(
    !rehearsal.archiveManifest || !rehearsal.archiveAsset || !rehearsal.originURL,
    "Requires independently verified archive-only key and authorized origin endpoint",
  );
  const path = rehearsal.archiveAsset!;
  expect(path).toMatch(/^assets\/[\w.-]+\.(?:js|css)$/u);
  const manifest = JSON.parse(readFileSync(rehearsal.archiveManifest!, "utf8")) as {
    assets: Record<string, string>;
  };
  expect(manifest.assets[path]).toMatch(/^[a-f0-9]{64}$/u);
  const approvedOrigin = new URL(rehearsal.originURL!);
  expect(
    ["127.0.0.1", "localhost", "[::1]"].includes(approvedOrigin.hostname) &&
      approvedOrigin.href === approvedOrigin.origin + "/",
  ).toBe(true);
  const url = new URL("/" + path, approvedOrigin);
  const source = await playwright.request.newContext();
  try {
    const originDoc = await get(source, new URL("/", approvedOrigin).href);
    expect(originDoc.status()).toBe(200);
    expect(originDoc.headers()["x-od-release"]).toBe(digest);
    expect(originDoc.headers()["cache-control"]).toContain("no-store");
    const response = await get(source, url.href);
    expect(response.status()).toBe(200);
    expect(response.headers()["server-timing"]).toContain('odAssetArchive;desc="hit"');
    expect(hash(await response.body())).toBe(manifest.assets[path]);
  } finally {
    await source.dispose();
  }
});

test("rehearsal legacy cutback preserves all 22 deep links and query", async ({ request }) => {
  test.skip(phase !== "legacy");
  const query = "?t=1&t=2&next=%2F";
  for (const prefix of legacyPrefixes) {
    const suffix = `/${prefix}/rehearsal${query}`;
    const response = await get(request, "/motion" + suffix);
    expect.soft(response.status(), prefix).toBe(302);
    expect.soft(response.headers().location === suffix, prefix).toBe(true);
    expect.soft(response.headers()["cache-control"], prefix).toContain("no-store");
  }
});

test("rehearsal marked tracking config is enabled", async ({ request }) => {
  const response = await get(request, motionPaths.tracking);
  expect(response.status()).toBe(200);
  const { enabled: trackingEnabled, posthogEnabled } = (await response.json()) as {
    enabled: boolean;
    posthogEnabled: boolean;
  };
  expect({ enabled: trackingEnabled, posthogEnabled }).toEqual({
    enabled: true,
    posthogEnabled: true,
  });
});

test("rehearsal marked collector readback matches", () => {
  test.skip(!rehearsal.trackingReadback, "Requires authorized, aggregate-only collector readback");
  const readback = JSON.parse(readFileSync(rehearsal.trackingReadback!, "utf8")) as {
    origin: string;
    runId: string;
    environment: string;
    startUtc: string;
    endUtc: string;
    rows: { event: string; rows: number; unique_events: number; matching_event_ids: number }[];
  };
  expect(Boolean(rehearsal.trackingRunId && rehearsal.trackingEnv)).toBe(true);
  expect(readback.origin).toBe(new URL(rehearsal.baseURL!).origin);
  expect(readback.runId).toBe(rehearsal.trackingRunId);
  expect(readback.environment).toBe(rehearsal.trackingEnv);
  expect(Date.parse(readback.startUtc)).toBeLessThan(Date.parse(readback.endUtc));
  expect(Date.parse(readback.endUtc)).toBeLessThanOrEqual(Date.now());
  const { rows } = readback;
  for (const event of ["page_view", "studio_load_result", "ui_click"]) {
    const row = rows.find((item) => item.event === event);
    expect(row?.rows).toBeGreaterThan(0);
    expect(row?.unique_events).toBe(row?.rows);
    expect(row?.matching_event_ids).toBe(row?.rows);
  }
});

async function readOnly(page: Page, origin: string) {
  const allowed = (url: URL) =>
    url.origin === origin && !/\/(?:login|logout|callback)(?:\/|$)/u.test(url.pathname);
  const followed = new Set<string>();
  await page.routeWebSocket("**/*", (socket) => socket.close());
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET" || !allowed(url)) return route.abort();
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 20_000 });
      const location = response.headers().location;
      if (response.status() >= 300 && response.status() < 400 && location) {
        const next = new URL(location, url);
        if (
          !request.isNavigationRequest() ||
          !allowed(next) ||
          followed.has(next.href) ||
          followed.size >= 8
        )
          return route.abort();
        followed.add(next.href);
        const target = JSON.stringify(next.href).replaceAll("<", "\\u003c");
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><script>location.replace(${target})</script>`,
        });
      }
      return route.fulfill({ response });
    } catch {
      return route.abort();
    }
  });
}

test("rehearsal registry and Motion bookmarks preserve query and fragment", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(phase !== "split");
  const registry = await get(request, "/__od/registry");
  expect(registry.status()).toBe(200);
  expect(registry.headers()["x-od-release"]).toBe(digest);
  expect(registry.headers()["cache-control"]).toContain("no-store");
  expect(registry.headers()["cf-cache-status"]).not.toBe("HIT");
  const { products, home } = (await registry.json()) as {
    products: { name: string }[];
    home: string;
  };
  expect(home).toBe("/motion/explore");
  expect(products.every((entry) => !Object.hasOwn(entry, "serviceUrl"))).toBe(true);
  const names = products.map(({ name }) => name);
  expect(names).toContain("motion");
  if (rehearsal.gameMode === "platform") expect(names).toContain("game");
  if (rehearsal.gameMode === "standalone") expect(names).not.toContain("game");

  await readOnly(page, new URL(baseURL!).origin);
  await documentRelease(request);
  await page.goto("/");
  await expect(page).toHaveURL(new URL(home, baseURL).href);
  const query = "?t=1&t=2&next=%2F#bookmark";
  for (const path of ["/explore", "/models", "/studios/shorts"]) {
    await documentRelease(request, path + query.split("#")[0]);
    const response = await page.goto(path + query);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(new URL("/motion" + path + query, baseURL).href);
    await expect(page.locator(".od-frame")).toBeVisible();
    await expect(page.locator('meta[name="od-release"]')).toHaveAttribute("content", digest!);
  }
});

test("rehearsal Game canonical paths follow the approved platform or standalone entry", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(!rehearsal.gameMode, "Requires an independently approved Game entry mode");
  const platform = rehearsal.gameMode === "platform";
  await readOnly(page, new URL(baseURL!).origin);
  const query = "?t=1&t=2&next=%2F#bookmark";
  const deep = rehearsal.gameDeepLink;
  expect(Boolean(deep && /^\/game\/[\w-]+(?:\/[\w-]+)*$/u.test(deep))).toBe(true);
  const ready = rehearsal.gameReadySelector?.trim();
  expect(Boolean(ready && !/^(?:html|body|\*|:root)$/iu.test(ready))).toBe(true);
  const paths = ["/game", deep!];
  if (platform)
    paths.push(...paths.flatMap((path) => ["/studios" + path, "/motion/studios" + path]));
  for (const path of paths) {
    const response = await get(request, path + query.split("#")[0], {
      Accept: "text/html",
      "Sec-Fetch-Dest": "document",
    });
    expect(response.status(), path).toBe(200);
    expect(response.headers()["x-od-release"], path).toBe(platform ? digest : undefined);
    expect(response.headers()["cf-cache-status"], path).not.toBe("HIT");
    if (platform) expect(response.headers()["cache-control"], path).toContain("no-store");
    const navigation = await page.goto(path + query);
    expect(navigation?.status(), path).toBe(200);
    const target = path.replace(/^\/(?:motion\/)?studios\/game/u, "/game");
    await expect(page).toHaveURL(new URL(target + query, baseURL).href);
    if (platform) {
      expect(navigation?.headers()["x-od-release"], path).toBe(digest);
      await expect(page.locator(".od-frame")).toBeVisible();
      await expect(page.locator('meta[name="od-release"]')).toHaveAttribute("content", digest!);
      await expect(
        page
          .locator(".od-product-host:not([hidden]):not([data-od-preparing]) [data-od-product=game]")
          .locator(ready!),
      ).toBeVisible();
      await expect(page.getByTestId("product-notice")).toHaveCount(0);
    } else {
      expect(navigation?.headers()["x-od-release"], path).toBeUndefined();
      await expect(page.locator('meta[name="od-release"]')).toHaveCount(0);
      await expect(page.locator(".od-frame")).toHaveCount(0);
      await expect(page.locator(ready!)).toBeVisible();
    }
  }
});

test("rehearsal cold original shell document loads its deferred module on the same release", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(phase !== "split");
  await readOnly(page, new URL(baseURL!).origin);
  const deferred = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<void>();
  const entry = /\/assets\/index-[\w-]+\.js$/u;
  await page.route(
    (url) => url.origin === new URL(baseURL!).origin && entry.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "GET") return route.abort();
      observed.resolve();
      await deferred.promise;
      await route.fallback();
    },
  );
  try {
    await page.goto("/", { waitUntil: "commit" });
    const time = await page.evaluate(() => performance.timeOrigin);
    await observed.promise;
    await documentRelease(request);
    deferred.resolve();
    await expect(page.locator(".od-frame")).toBeVisible({ timeout: 45_000 });
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(time);
    await expect(page.locator('meta[name="od-release"]')).toHaveAttribute("content", digest!);
  } finally {
    deferred.resolve();
  }
});

test("rehearsal held legacy and shell documents survive operator-controlled entry round trip", async ({
  browser,
  context,
  request,
  baseURL,
}) => {
  test.skip(
    phase !== "legacy" || !rehearsal.splitSignal || !rehearsal.cutbackSignal,
    "Requires two fresh operator signal paths and a pre-approved private entry window",
  );
  test.setTimeout(15 * 60_000);
  expect(existsSync(rehearsal.splitSignal!)).toBe(false);
  expect(existsSync(rehearsal.cutbackSignal!)).toBe(false);
  const origin = new URL(baseURL!).origin;
  const probe = rehearsal.mcpSessionFile
    ? await openMcpProbe(request, origin, rehearsal.mcpSessionFile)
    : undefined;
  let qaStream: Awaited<ReturnType<typeof openQaProbe>> | undefined;
  const waitForSignal = async (signal: string) => {
    let healthy = true;
    await expect
      .poll(
        async () => {
          if (probe) {
            const result = await probe.pulse();
            healthy = healthy && result;
          }
          if (qaStream) healthy = healthy && qaStream.alive();
          return existsSync(signal);
        },
        { intervals: [5_000], timeout: 7 * 60_000 },
      )
      .toBe(true);
    expect(healthy).toBe(true);
  };
  try {
    if (rehearsal.authState && rehearsal.projectId) {
      qaStream = await openQaProbe(browser, origin);
      await expect.poll(() => qaStream?.received()).toBe(true);
    }
    const legacy = await context.newPage();
    await readOnly(legacy, origin);
    const oldDoc = await legacy.goto("/explore");
    expect(oldDoc?.status()).toBe(200);
    expect(oldDoc?.headers()["x-od-release"]).toBeUndefined();
    await expect(legacy.locator(".od-frame")).toHaveCount(0);
    const legacyTime = await legacy.evaluate(() => performance.timeOrigin);
    await waitForSignal(rehearsal.splitSignal!);
    await documentRelease(request);
    await legacy.evaluate(() => history.pushState(null, "", "/editor"));
    await legacy.goBack();
    await legacy.goForward();
    await expect(legacy.getByTestId("project-auth-required")).toBeVisible();
    expect(await legacy.evaluate(() => performance.timeOrigin)).toBe(legacyTime);
    const shell = await context.newPage();
    await readOnly(shell, origin);
    await shell.goto("/motion/explore");
    await expect(shell.locator(".od-frame")).toBeVisible();
    const shellTime = await shell.evaluate(() => performance.timeOrigin);
    await waitForSignal(rehearsal.cutbackSignal!);
    const response = await get(request, "/motion/explore?t=1&t=2&next=%2F");
    expect(response.status()).toBe(302);
    expect(response.headers().location).toBe("/explore?t=1&t=2&next=%2F");
    await shell.evaluate(() => history.pushState(null, "", "/motion/editor"));
    await shell.goBack();
    await shell.goForward();
    await expect.soft(shell.getByTestId("project-auth-required")).toBeVisible();
    expect.soft(await shell.evaluate(() => performance.timeOrigin)).toBe(shellTime);
    await shell.reload();
    await expect(shell).toHaveURL(origin + "/editor");
  } finally {
    probe?.close();
    await qaStream?.close();
  }
});

async function expectQaCookie(context: BrowserContext, origin: string) {
  const cookie = (await context.cookies(origin)).find(({ name }) => name === "om_session");
  expect(
    Boolean(
      cookie?.secure &&
      cookie.httpOnly &&
      cookie.path === "/" &&
      cookie.sameSite === "Lax" &&
      cookie.domain === new URL(origin).hostname,
    ),
  ).toBe(true);
}

async function openQaProbe(browser: Browser, baseURL: string) {
  const context = await browser.newContext({
    storageState: resolvePath(root, rehearsal.authState!),
    baseURL,
    serviceWorkers: "block",
  });
  try {
    const me = await get(context.request, "/auth/me");
    expect(me.status()).toBe(200);
    await expectQaCookie(context, baseURL);
    const project = rehearsal.projectId!;
    expect((await get(context.request, motionPaths.project(project))).status()).toBe(200);
    const endpoint = new URL(
      motionPaths.events + "?" + new URLSearchParams({ projectId: project, orderedEdits: "1" }),
      baseURL,
    );
    const cookies = await context.cookies(endpoint.href);
    const stream = await openEventStream(endpoint, {
      Cookie: cookies.map(({ name, value }) => name + "=" + value).join("; "),
    });
    return {
      alive: stream.alive,
      received: stream.received,
      async close() {
        stream.close();
        await context.close();
      },
    };
  } catch {
    await context.close();
    throw new Error("Authorized QA session, project read or event stream failed");
  }
}

test("rehearsal authorized QA session and editor SSE remain usable", async ({
  browser,
  baseURL,
}) => {
  test.skip(
    !rehearsal.authState || !rehearsal.projectId,
    "Requires an approved isolated QA account and read-only fixture project",
  );
  const stream = await openQaProbe(browser, baseURL!);
  try {
    await expect.poll(() => stream.received(), { timeout: 15_000 }).toBe(true);
    expect(stream.alive()).toBe(true);
  } finally {
    await stream.close();
  }
});

interface QaFixture {
  storageState: string;
  accountId: string;
  workspaceId: string;
  projectId: string;
  featureEnabled: boolean;
}

function readQaFixtures(origin: string) {
  try {
    const data = JSON.parse(readFileSync(rehearsal.qaFixtures!, "utf8")) as {
      origin: string;
      accounts: QaFixture[];
      featureSnapshot: { generation: number; digest: string };
    };
    if (
      data.origin !== origin ||
      origin !== "https://apps-test.powerformer.net" ||
      !Number.isSafeInteger(data.featureSnapshot.generation) ||
      data.featureSnapshot.generation < 1 ||
      !/^[a-f0-9]{64}$/u.test(data.featureSnapshot.digest) ||
      !Array.isArray(data.accounts) ||
      data.accounts.length !== 2 ||
      !data.accounts.every(
        (entry) =>
          [entry.storageState, entry.accountId, entry.workspaceId, entry.projectId].every(
            (value) => typeof value === "string" && value.length > 0 && value.trim() === value,
          ) && typeof entry.featureEnabled === "boolean",
      ) ||
      data.accounts.every((entry) => entry.featureEnabled) ||
      new Set(data.accounts.map((entry) => resolvePath(root, entry.storageState))).size !== 2 ||
      !(["accountId", "workspaceId", "projectId"] as const).every(
        (key) => new Set(data.accounts.map((entry) => entry[key])).size === 2,
      )
    )
      throw new Error("Invalid QA fixture matrix");
    return data;
  } catch {
    throw new Error(
      "Provide two distinct authorized QA accounts, workspaces and projects for fixed Test",
    );
  }
}

test("rehearsal fixed Test matches distinct QA account and workspace identities and feature decisions", async ({
  browser,
  request,
  baseURL,
}) => {
  test.skip(!rehearsal.qaFixtures, "Requires approved Test-only QA fixture matrix");
  const origin = new URL(baseURL!).origin;
  const { accounts, featureSnapshot } = readQaFixtures(origin);
  const anonymous = await get(request, FEATURE_PROBE_PATH);
  expect(anonymous.status()).toBe(200);
  expect(anonymous.headers()["cache-control"]).toContain("no-store");
  expect(anonymous.headers()["cf-cache-status"]).not.toBe("HIT");
  expect(anonymous.headers()["x-od-release"]).toBe(digest);
  expect(await anonymous.json()).toEqual({ value: false, reason: "DISABLED" });

  for (const fixture of accounts) {
    const context = await browser
      .newContext({
        storageState: resolvePath(root, fixture.storageState),
        baseURL: origin,
        serviceWorkers: "block",
      })
      .catch(() => {
        throw new Error("QA browser state could not be loaded");
      });
    try {
      const state = await context.storageState();
      expect(state.cookies.every(({ domain }) => domain === new URL(origin).hostname)).toBe(true);
      expect(state.origins.every((entry) => entry.origin === origin)).toBe(true);
      await expectQaCookie(context, origin);
      const account = await get(context.request, motionPaths.account);
      expect(account.status()).toBe(200);
      expect(account.headers()["content-type"]).toContain("application/json");
      const summary = (await account.json()) as {
        authenticated?: boolean;
        user?: { id?: string };
        activeWorkspace?: { id?: string };
      };
      expect(summary.authenticated === true && summary.user?.id === fixture.accountId).toBe(true);
      expect(summary.activeWorkspace?.id === fixture.workspaceId).toBe(true);
      const project = await get(context.request, motionPaths.project(fixture.projectId));
      expect(project.status()).toBe(200);
      expect(project.headers()["content-type"]).toContain("application/json");
      expect(((await project.json()) as { id?: string }).id === fixture.projectId).toBe(true);
      const feature = await get(context.request, FEATURE_PROBE_PATH);
      expect(feature.status()).toBe(200);
      expect(feature.headers()["cache-control"]).toContain("no-store");
      expect(feature.headers()["cf-cache-status"]).not.toBe("HIT");
      expect(feature.headers()["x-od-release"]).toBe(digest);
      const decision = (await feature.json()) as {
        value?: boolean;
        reason?: string;
        generation?: number;
        digest?: string;
      };
      expect(decision.value).toBe(fixture.featureEnabled);
      expect(decision.reason).toBe(fixture.featureEnabled ? "STATIC" : "DISABLED");
      expect(decision.generation).toBe(featureSnapshot.generation);
      expect(decision.digest).toBe(featureSnapshot.digest);
    } finally {
      await context.close();
    }
  }
});
