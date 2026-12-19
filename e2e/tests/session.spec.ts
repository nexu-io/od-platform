import { localSidebar, appsHref } from "../../registry/local-sidebar.ts";
import { createServer } from "node:http";
import { productApiPrefix, storageKey } from "@opendesignai/contracts";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import registry from "../registry.json" with { type: "json" };

const product = "alpha";
const prefix = `${productApiPrefix(product)}/fixture-session`;
const auth = `${prefix}/auth`;
const pricing = `${prefix}/fixture-pricing`;
const browserDevice = storageKey("shell", "device-id");
const service = new URL(registry.products.find(({ name }) => name === product)!.serviceUrl!);
const workspaces = [
  { id: "personal", name: "Personal", role: "owner" },
  { id: "studio", name: "Studio", role: "editor" },
];

async function configureRegistry(context: BrowserContext, options: { sidebar: boolean }) {
  await context.route("**/__od/registry", async (route) => {
    const response = await route.fetch();
    const settings = (await response.json()) as typeof registry;
    await route.fulfill({
      json: {
        ...settings,
        ...(options.sidebar && {
          sidebar: {
            ...localSidebar,
            frames: ["alpha"],
            items: { ...localSidebar.items, designStudio: "/alpha" },
          },
        }),
        links: { ...settings.links, pricing },
        services: { product: prefix, auth },
        products: settings.products.map((entry) =>
          entry.name === product
            ? { ...entry, features: { ...entry.features, sessionProbe: true } }
            : entry,
        ),
      },
    });
  });
}

const test = base.extend<{
  upstream: {
    sidebar: boolean;
    signedIn: boolean;
    silentSucceeds: boolean;
    silentCalls: number;
    workspace: number;
    oneTap: boolean;
    exchanged: unknown[];
    refreshes: number;
  };
}>({
  upstream: async ({ context }, run) => {
    const upstream = {
      sidebar: false,
      signedIn: false,
      silentSucceeds: false,
      silentCalls: 0,
      workspace: 0,
      oneTap: false,
      exchanged: [] as unknown[],
      refreshes: 0,
    };
    await configureRegistry(context, upstream);
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", service);
      const json = (status: number, body: unknown) => {
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify(body));
      };
      const body = async (): Promise<unknown> => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      };
      const redirect = (target: string) => {
        response.writeHead(302, { location: target });
        response.end();
      };
      if (url.pathname === `${prefix}/account/summary` && request.method === "GET") {
        if (url.searchParams.get("refresh") === "true") upstream.refreshes += 1;
        if (!upstream.signedIn) {
          json(401, { errorCode: "auth_required" });
          return;
        }
        json(200, {
          authenticated: true,
          authMode: "oidc",
          authMethod: "session_cookie",
          upgradeHandoffEnabled: true,
          user: { id: "motion-user", appUserId: "platform-user", displayName: "Alice" },
          activeWorkspace: workspaces[upstream.workspace],
          workspaces,
          billing: { plan: "free", balanceUsd: "24.50" },
        });
      } else if (
        url.pathname === `${prefix}/account/workspaces/switch` &&
        request.method === "POST"
      ) {
        const { workspaceId } = (await body()) as { workspaceId: string };
        upstream.workspace = workspaces.findIndex(({ id }) => id === workspaceId);
        json(200, { ok: true });
      } else if (url.pathname === `${auth}/login` && request.method === "GET") {
        if (url.searchParams.get("prompt") === "none") {
          upstream.silentCalls += 1;
          upstream.signedIn = upstream.silentSucceeds;
        } else {
          upstream.signedIn = true;
        }
        redirect(url.searchParams.get("returnTo") ?? "/");
      } else if (url.pathname === `${auth}/silent-complete`) {
        response.writeHead(200, { "content-type": "text/html", "x-frame-options": "SAMEORIGIN" });
        response.end("<title>Silent sign-in complete</title>");
      } else if (url.pathname === `${auth}/logout` && request.method === "POST") {
        upstream.signedIn = false;
        json(200, { ok: true });
      } else if (
        url.pathname === `${auth}/one-tap/challenge` &&
        upstream.oneTap &&
        request.method === "POST"
      ) {
        json(200, {
          challengeId: "challenge",
          nonce: "nonce",
          clientId: "fixture.apps.googleusercontent.com",
        });
      } else if (
        url.pathname === `${auth}/one-tap` &&
        upstream.oneTap &&
        request.method === "POST"
      ) {
        upstream.exchanged.push(await body());
        upstream.signedIn = true;
        json(200, { authenticated: true, user: { appUserId: "platform-user" }, planTier: "free" });
      } else if (url.pathname === `${auth}/upgrade-handoff` && request.method === "GET") {
        redirect(`${pricing}${url.search}`);
      } else if (url.pathname === pricing) {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<title>Pricing</title>");
      } else if (url.pathname === `${prefix}/tracking`) {
        json(200, { enabled: true, accepted: true });
      } else {
        json(404, { error: "not found" });
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(Number(service.port), service.hostname, resolve);
    });
    try {
      await run(upstream);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
});

const account = (page: Page) => page.getByLabel("Product account", { exact: true });
const accountEvent = (page: Page) => page.getByLabel("Product account event");

test("updates the combined header and product when a session starts outside the shell", async ({
  page,
  upstream,
}) => {
  await page.goto("/alpha/explore?productHeader");
  const header = page.getByRole("banner", { name: "Alpha header" });
  const signIn = header.getByRole("button", { name: "Sign in", exact: true });
  await expect(signIn).toBeVisible();
  await expect(account(page)).toContainText('"state":"signed-out"');

  upstream.signedIn = true;
  const summary = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === `${prefix}/account/summary` && url.search === "";
  });
  await page.locator("body").dispatchEvent("visibilitychange", { bubbles: true });
  expect((await summary).status()).toBe(200);
  await expect(header.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect(signIn).toHaveCount(0);
  await expect(accountEvent(page)).toContainText('"state":"signed-in"');
});

test("provides the session bridge and restores a pending intent after interactive login", async ({
  page,
  upstream,
}) => {
  await page.goto("/alpha/explore");
  await expect(page.getByLabel("Session capability")).toHaveText("available");
  await expect(account(page)).toContainText('"state":"signed-out"');
  await page.getByRole("button", { name: "Save draft and sign in" }).click();
  await expect(page).toHaveURL(/\/alpha\/explore\?returned=1#resume$/);
  await expect(account(page)).toContainText('"name":"Alice"');
  expect(upstream.signedIn).toBe(true);
  await page.getByRole("button", { name: "Read intent" }).click();
  await expect(page.getByLabel("Pending intent")).toContainText('"idempotencyKey":"draft-1"');
  await expect(page.getByLabel("Pending intent")).toContainText('"prompt":"A comet"');
  await page.getByRole("button", { name: "Clear intent" }).click();
  await expect(page.getByLabel("Pending intent")).toHaveText("null");
});

test("silently recovers a 401 once and refreshes the account", async ({ page, upstream }) => {
  upstream.signedIn = true;
  await page.goto("/alpha/explore");
  await expect(account(page)).toContainText('"state":"signed-in"');
  upstream.signedIn = false;
  upstream.silentSucceeds = true;
  await page.getByRole("button", { name: "Report 401" }).click();
  await expect(page.getByLabel("Recovery outcome")).toContainText('"handled":true');
  await expect(account(page)).toContainText('"state":"signed-in"');
  expect(upstream.silentCalls).toBe(1);
  expect(upstream.refreshes).toBeGreaterThanOrEqual(1);
});

test("requires interactive login after failed silent recovery without looping", async ({
  page,
  upstream,
}) => {
  upstream.signedIn = true;
  await page.goto("/alpha/explore");
  await expect(account(page)).toContainText('"state":"signed-in"');
  upstream.signedIn = false;
  await page.getByRole("button", { name: "Report 401" }).click();
  await expect(accountEvent(page)).toContainText('"state":"reauth-required"');
  await expect(page.getByLabel("Recovery outcome")).toContainText('"sessionExpired":true');
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Report 401" }).click();
  expect(upstream.silentCalls).toBe(1);
});

test("keeps the sign-in entry and other products usable while the session service returns 503", async ({
  page,
  upstream,
}) => {
  const summary = `**${prefix}/account/summary*`;
  await page.route(summary, (route) =>
    route.fulfill({ status: 503, json: { errorCode: "service_unavailable" } }),
  );
  await page.goto("/alpha/explore");
  const controls = page.locator(".od-session-controls");
  const notice = controls.getByRole("status").filter({ hasText: "retry shortly" });
  const signIn = controls.getByRole("button", { name: "Sign in", exact: true });
  await expect(notice).toBeVisible();
  await expect(signIn).toBeEnabled();
  await expect(account(page)).toContainText('"state":"unavailable"');

  await page.getByLabel("Switch product").selectOption({ label: "Beta" });
  await expect(page.getByTestId("beta-title")).toBeVisible();
  await expect(notice).toBeVisible();
  await expect(signIn).toBeEnabled();

  upstream.signedIn = true;
  await page.unroute(summary);
  await controls.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(controls.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(signIn).toHaveCount(0);
});

test("leaves loading for the notice when the session request never answers", async ({
  page,
  upstream,
}) => {
  await page.clock.install();
  const summary = `**${prefix}/account/summary*`;
  const hung = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(summary, async (route) => {
    hung.resolve();
    await release.promise;
    await route.abort("timedout");
  });
  try {
    await page.goto("/alpha/explore");
    await hung.promise;
    await expect(page.getByLabel("Switch product")).toBeVisible();
    const controls = page.locator(".od-session-controls");
    await expect(controls).toHaveCount(0);

    await page.clock.fastForward(15_000);
    await expect(controls.getByRole("status")).toContainText("retry shortly");
    await expect(controls.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    await expect(account(page)).toContainText('"state":"unavailable"');
    expect(upstream.signedIn).toBe(false);
  } finally {
    release.resolve();
  }
});

test("marks the collapsed account menu while the session service returns 503", async ({
  page,
  upstream,
}) => {
  const summary = `**${prefix}/account/summary*`;
  await page.route(summary, (route) =>
    route.fulfill({ status: 503, json: { errorCode: "service_unavailable" } }),
  );
  await page.goto("/alpha/explore?productHeader=account-menu");
  const header = page.getByRole("banner", { name: "Alpha header" });
  const trigger = header.getByRole("button", { name: "Account menu", exact: true });
  await expect(trigger).toHaveAttribute("data-od-status", "degraded");
  await expect(trigger).toHaveAttribute("title", /retry shortly/u);
  await expect(trigger).toHaveAccessibleDescription(/retry shortly/u);
  await expect(header.getByRole("status")).toHaveCount(0);

  await trigger.click();
  await expect(header.getByRole("status")).toContainText("retry shortly");
  await expect(
    header.getByRole("button", { name: "Sign in with OpenDesign", exact: true }),
  ).toBeVisible();

  upstream.signedIn = true;
  await page.unroute(summary);
  await header.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(trigger).not.toHaveAttribute("data-od-status");
  await expect(trigger).toHaveAttribute("title", "Account menu");
});

test("shows workspace, balance and expired-session actions in the product account menu", async ({
  page,
  upstream,
}) => {
  upstream.signedIn = true;
  await page.goto("/alpha/explore?productHeader=account-menu");
  const header = page.getByRole("banner", { name: "Alpha header" });
  const trigger = header.getByRole("button", { name: "Account menu", exact: true });
  await expect(account(page)).toContainText('"state":"signed-in"');
  await trigger.click();
  const workspace = header.getByRole("combobox", { name: "Workspace", exact: true });
  await expect(workspace).toHaveValue("personal");
  const balance = header.getByRole("link", { name: /Available balance/u });
  await expect(balance).toContainText("$24.50");
  await workspace.selectOption("studio");
  await expect(workspace).toHaveValue("studio");
  await expect(account(page)).toContainText('"id":"studio"');

  upstream.signedIn = false;
  await page.getByRole("button", { name: "Report 401" }).click();
  await expect(trigger).toHaveAttribute("data-reauth", "true");
  await trigger.click();
  await expect(header.getByRole("status")).toHaveText(
    "Your session has expired. Sign in again to continue.",
  );
  await expect(
    header.getByRole("button", { name: "Sign in with OpenDesign", exact: true }),
  ).toBeVisible();
  await expect(balance).toHaveCount(0);
});

test("synchronizes workspace, logout and sign-in across tabs and rotates the tracking device on logout", async ({
  page,
  context,
  upstream,
}) => {
  upstream.signedIn = true;
  await page.goto("/alpha/explore");
  await expect(account(page)).toContainText('"id":"personal"');
  const peer = await context.newPage();
  await peer.goto("/alpha/explore");
  await expect(account(peer)).toContainText('"id":"personal"');
  const readDevice = async () =>
    (await context.storageState()).origins[0]?.localStorage.find(
      ({ name }) => name === browserDevice,
    )?.value;
  await expect.poll(readDevice).toBeTruthy();
  const oldDevice = await readDevice();

  await page.getByLabel("Workspace", { exact: true }).selectOption("studio");
  await expect(accountEvent(page)).toContainText('"id":"studio"');
  await expect(accountEvent(peer)).toContainText('"id":"studio"');
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(accountEvent(page)).toContainText('"state":"signed-out"');
  await expect(accountEvent(peer)).toContainText('"state":"signed-out"');
  const newDevice = await readDevice();
  expect(newDevice).toBeTruthy();
  expect(newDevice).not.toBe(oldDevice);
  await peer.reload();
  await expect(account(peer)).toContainText('"state":"signed-out"');
  expect(upstream.silentCalls).toBe(0);

  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(account(page)).toContainText('"state":"signed-in"');
  await expect(accountEvent(peer)).toContainText('"state":"signed-in"');
});

test("exchanges a One Tap challenge and opens Pricing with registered attribution", async ({
  page,
  upstream,
}) => {
  upstream.oneTap = true;
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { this.options = options; },
        prompt() { this.options.callback({ credential: "fixture-credential", select_by: "user" }); },
        cancel() {},
      } } };`,
    }),
  );
  await page.goto("/alpha/explore?ref=launch&utm_source=landing");
  await expect(page).toHaveURL(/\/fixture-pricing\?/);
  await expect(page).toHaveTitle("Pricing");
  const params = new URL(page.url()).searchParams;
  expect(params.get("od_entry_source")).toBe("openmotion_manage_subscription");
  expect(params.get("od_entry_id")).toMatch(/^[0-9a-f-]{36}$/);
  expect(params.get("utm_source")).toBe("fixture-alpha");
  expect(params.get("utm_medium")).toBe("onetap");
  expect(params.get("expectedAppUserId")).toBe("platform-user");
  expect(params.get("requireAuth")).toBe("1");
  expect(upstream.exchanged).toEqual([
    expect.objectContaining({
      challengeId: "challenge",
      referralCode: "launch",
      attribution: expect.objectContaining({ utmSource: "landing" }),
    }),
  ]);
});

const pauseDecision = () => ({
  started: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
  finished: Promise.withResolvers<void>(),
});

test("observes feature decisions and fails closed on transport and account changes", async ({
  page,
  upstream,
}) => {
  upstream.signedIn = true;
  await page.clock.install();
  const nodeId = "motion.platform.flag-probe";
  const digest = "a".repeat(64);
  const decision = (value: boolean, generation: number) => ({
    value,
    reason: value ? "STATIC" : "DISABLED",
    generation,
    digest,
  });
  let next = decision(false, 1);
  let status = 200;
  let pending: ReturnType<typeof pauseDecision> | undefined;
  await page.route(`**/__od/features/v1/${nodeId}`, async (route) => {
    const response = { status, json: next };
    const blocked = pending;
    pending = undefined;
    blocked?.started.resolve();
    await blocked?.release.promise;
    try {
      await route.fulfill(response);
    } catch (error) {
      if (!blocked) throw error;
      console.warn("Canceled delayed fixture decision");
    } finally {
      blocked?.finished.resolve();
    }
  });
  await page.goto("/alpha/explore?featureProbe");
  await expect(account(page)).toContainText('"state":"signed-in"');
  const marker = page.getByTestId("feature-marker");
  const receipt = page.getByLabel("Feature observation");
  await expect(receipt).toContainText('"generation":1');
  await expect(marker).toHaveCount(0);
  const poll = async (value: boolean, generation: number) => {
    next = decision(value, generation);
    await page.clock.fastForward(5_000);
    await expect(receipt).toContainText(`"generation":${generation}`);
    await expect(marker).toHaveCount(value ? 1 : 0);
  };
  await poll(true, 2);
  expect(JSON.parse(await receipt.innerText())).toEqual({
    ...next,
    nodeId,
    observedAt: expect.any(String),
  });
  await poll(false, 3);
  await poll(true, 4);
  await poll(false, 5);
  await poll(true, 6);
  status = 401;
  await page.clock.fastForward(5_000);
  await expect(marker).toHaveCount(0);
  await expect(receipt).toContainText('"reason":"ERROR"');
  status = 200;
  await poll(true, 7);
  const timeout = (pending = pauseDecision());
  try {
    await page.clock.fastForward(5_000);
    await timeout.started.promise;
    await page.clock.fastForward(5_000);
    await expect(marker).toHaveCount(0);
    await expect(receipt).toContainText('"reason":"ERROR"');
  } finally {
    timeout.release.resolve();
  }
  await timeout.finished.promise;
  await poll(true, 8);

  const old = (pending = pauseDecision());
  try {
    await page.clock.fastForward(5_000);
    await old.started.promise;
    next = decision(false, 9);
    await page.getByLabel("Workspace", { exact: true }).selectOption("studio");
    await expect(accountEvent(page)).toContainText('"id":"studio"');
    await expect(receipt).toContainText('"generation":9');
  } finally {
    old.release.resolve();
  }
  await old.finished.promise;
  await page.clock.runFor(1);
  await expect(receipt).toContainText('"generation":9');
  await expect(marker).toHaveCount(0);
  await poll(true, 10);
  status = 404;
  await page.clock.fastForward(5_000);
  await expect(marker).toHaveCount(0);
  await expect(receipt).toContainText('"reason":"ERROR"');
});

test("sidebar guest signs in and signs out through the shell session", async ({
  page,
  upstream,
}) => {
  upstream.sidebar = true;
  await page.goto("/alpha/explore");
  const side = page.locator(".od-side");
  await side.getByRole("button", { name: "Get started" }).click();
  await expect(side.locator(".od-side-user")).toContainText("Alice");
  await expect(side.getByRole("link", { name: "Tasks" })).toHaveAttribute(
    "href",
    appsHref("/agent"),
  );
  await expect(side.locator(".od-side-explore")).toHaveAttribute(
    "href",
    appsHref("/explore?entry=workspace"),
  );
  await expect(side.locator(".od-side-motionStudio")).toHaveAttribute(
    "href",
    appsHref("/agent?mode=motion"),
  );
  await expect(side.locator(".od-side-designStudio")).toHaveAttribute(
    "href",
    "/alpha?mode=design&scene=prototype",
  );
  await expect(account(page)).toContainText('"state":"signed-in"');
  await side.getByRole("button", { name: "Account menu" }).click();
  await side.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(side.getByRole("button", { name: "Get started" })).toBeVisible();
  expect(upstream.signedIn).toBe(false);
});

test("sidebar clears the active search when another tab switches workspace", async ({
  page,
  context,
  upstream,
}) => {
  upstream.signedIn = true;
  await page.goto("/alpha/explore");
  await expect(account(page)).toContainText('"id":"personal"');
  upstream.sidebar = true;
  const peer = await context.newPage();
  await peer.goto("/alpha/explore");
  await expect(account(peer)).toContainText('"id":"personal"');
  const search = peer.getByRole("button", { name: "Search menus and tasks" });
  await search.click();
  const input = peer.getByRole("searchbox");
  await input.fill("personal draft");
  await page.getByLabel("Workspace", { exact: true }).selectOption("studio");
  await expect(accountEvent(peer)).toContainText('"id":"studio"');
  await expect(input).toBeHidden();
  await search.click();
  await expect(input).toHaveValue("");
});
