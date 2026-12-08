import { createServer } from "node:http";
import { productApiPrefix, storageKey } from "@opendesignai/contracts";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import registry from "../registry.json" with { type: "json" };
import { storeValues } from "./helpers.ts";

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

async function configureRegistry(context: BrowserContext) {
  await context.route("**/__od/registry", async (route) => {
    const response = await route.fetch();
    const settings = (await response.json()) as typeof registry;
    await route.fulfill({
      json: {
        ...settings,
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
    signedIn: boolean;
    silentSucceeds: boolean;
    silentCalls: number;
    workspace: number;
    oneTap: boolean;
    quota: number | undefined;
    exchanged: unknown[];
    refreshes: number;
  };
}>({
  upstream: async ({ context }, run) => {
    const upstream = {
      signedIn: false,
      silentSucceeds: false,
      silentCalls: 0,
      workspace: 0,
      oneTap: false,
      quota: undefined as number | undefined,
      exchanged: [] as unknown[],
      refreshes: 0,
    };
    await configureRegistry(context);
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
          billing: {
            plan: "free",
            balanceUsd: "24.50",
            ...(upstream.quota !== undefined && {
              quota: { kind: "5h", remainingPercent: upstream.quota, resetsAt: null },
            }),
          },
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

for (const theme of ["light", "dark"] as const) {
  test(`chrome account slots and quota use platform tokens in ${theme} theme`, async ({
    page,
    upstream,
  }) => {
    upstream.signedIn = true;
    upstream.quota = 40;
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/alpha/explore?productHeader=account-menu");
    await storeValues(page, "local", { [storageKey("shell", "theme")]: JSON.stringify({ theme }) });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const header = page.getByRole("banner", { name: "Alpha header" });
    await expect(header.locator("[stroke-dasharray]")).toHaveAttribute(
      "stroke-dasharray",
      "40 100",
    );
    await header.getByRole("button", { name: "Account menu", exact: true }).click();
    const panel = header.getByRole("group", { name: "Account menu", exact: true });
    await expect(panel).toBeVisible();
    const quota = panel.locator(".od-chrome-quota-meter");
    await expect(quota).toHaveCSS("height", "4px");
    await expect(panel.getByRole("link", { name: /Remaining 40%/u })).toContainText("$24.50");
    const colors = await panel.evaluate((element) => {
      const style = getComputedStyle(element);
      const meter = element.querySelector(".od-chrome-quota-meter")!;
      const sample = document.createElement("span");
      sample.style.color = "var(--od-brand)";
      element.append(sample);
      const brand = getComputedStyle(sample).color;
      sample.style.color = "var(--od-raised)";
      const raised = getComputedStyle(sample).color;
      sample.remove();
      return {
        brand,
        raised,
        menu: style.backgroundColor,
        quota: getComputedStyle(meter, "::before").backgroundColor,
      };
    });
    expect(colors.menu).toBe(colors.raised);
    expect(colors.quota).toBe(colors.brand);
  });
}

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
