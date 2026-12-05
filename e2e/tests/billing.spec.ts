import { createServer } from "node:http";
import { productApiPrefix } from "@opendesignai/contracts";
import { expect, test as base, type Page } from "@playwright/test";
import registry from "../registry.json" with { type: "json" };

const prefix = `${productApiPrefix("alpha")}/fixture-billing`;
const auth = `${prefix}/auth`;
const service = new URL(registry.products.find(({ name }) => name === "alpha")!.serviceUrl!);
const at = "2026-11-22T00:00:00.000Z";
const media = [
  { provider: "fixture", modelId: "a", label: "Image A", modality: "image" },
  { provider: "fixture", modelId: "b", label: "Video B", modality: "video" },
];
const defaults = { image: "fixture:a", video: "fixture:b" };
const workspaces = [
  { id: "personal", name: "Personal", role: "owner" },
  { id: "studio", name: "Studio", role: "editor" },
];

type TrackingEvent = { event: string; properties: Record<string, unknown> };

type Upstream = {
  signedIn: boolean;
  accountId: string;
  plan: string;
  workspace: number;
  summaryCalls: string[];
  modelsCalls: string[];
  resolutionCalls: string[];
  handoffs: string[];
  login: URLSearchParams[];
  catalogStatus: number;
  modelRows: typeof media;
  telemetry: TrackingEvent[];
  tracert: TrackingEvent[];
  campaignEndsAt: string;
};

const test = base.extend<{ upstream: Upstream }>({
  upstream: async ({ context }, run) => {
    const upstream: Upstream = {
      signedIn: true,
      accountId: "fixture-user",
      plan: "plus",
      workspace: 0,
      summaryCalls: [],
      modelsCalls: [],
      resolutionCalls: [],
      handoffs: [],
      login: [],
      catalogStatus: 200,
      modelRows: media,
      telemetry: [],
      tracert: [],
      campaignEndsAt: "2026-12-12T00:00:00+08:00",
    };
    await context.route("**/__od/registry", async (route) => {
      const response = await route.fetch();
      const settings = (await response.json()) as typeof registry;
      await route.fulfill({
        json: {
          ...settings,
          services: { product: prefix, auth },
          links: {
            ...settings.links,
            pricing: "https://pricing.example.test/pricing/",
            billingConsole: "https://console.example.test/cloud/dashboard?billing=plan",
          },
          products: settings.products.map((entry) =>
            entry.name === "alpha"
              ? { ...entry, features: { ...entry.features, billingProbe: true } }
              : entry,
          ),
        },
      });
    });
    await context.route("**/__od/campaigns", (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          serverTime: at,
          campaigns: [
            {
              id: "black_friday_2026",
              window: { startsAt: "2026-11-21T18:00:00+08:00", endsAt: upstream.campaignEndsAt },
              audience: { products: ["alpha"] },
              attribution: {
                utmCampaign: "black_friday_2026",
                entrySource: "openmotion_manage_subscription",
              },
              placements: { "shell.banner": { cta: { kind: "pricing", medium: "banner" } } },
            },
          ],
        },
      }),
    );
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", service);
      const json = (status: number, body: unknown) => {
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify(body));
      };
      const redirect = (target: string) => {
        response.writeHead(302, { location: target });
        response.end();
      };
      const readBody = async (): Promise<unknown> => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      };
      switch (url.pathname) {
        case `${prefix}/account/summary`:
          upstream.summaryCalls.push(url.search);
          if (!upstream.signedIn) {
            json(401, { code: "auth_required", authMode: "oidc" });
            return;
          }
          json(200, {
            authenticated: true,
            authMode: "oidc",
            upgradeHandoffEnabled: true,
            user: { id: upstream.accountId, appUserId: "billing-user", displayName: "Alice" },
            activeWorkspace: workspaces[upstream.workspace],
            workspaces,
            billing: {
              plan: upstream.plan,
              balanceUsd: "11.25",
              mediaEntitlement: "included",
              quota: { kind: "5h", remainingPercent: 75, resetsAt: null },
            },
          });
          return;
        case `${prefix}/account/workspaces/switch`:
          upstream.workspace = 1;
          upstream.plan = "pro";
          json(200, { ok: true });
          return;
        case `${prefix}/account/resolution-cap`:
          upstream.resolutionCalls.push(url.searchParams.get("modelId") ?? "");
          json(200, { cap: "2K" });
          return;
        case `${prefix}/models/catalog`:
          upstream.modelsCalls.push(url.search);
          json(upstream.catalogStatus, { mode: "mock", defaults, models: upstream.modelRows });
          return;
        case `${auth}/login`:
          if (url.searchParams.get("prompt") !== "none") {
            upstream.login.push(url.searchParams);
            upstream.signedIn = true;
          }
          redirect(url.searchParams.get("returnTo") ?? "/");
          return;
        case `${auth}/silent-complete`:
          response.end("<title>Silent sign-in</title>");
          return;
        case `${auth}/upgrade-handoff`:
          upstream.handoffs.push(url.search);
          redirect(`${prefix}/pricing${url.search}`);
          return;
        case `${prefix}/pricing`:
          response.writeHead(200, { "content-type": "text/html" });
          response.end("<title>Pricing</title>");
          return;
        case `${prefix}/tracking`:
          if (request.method === "POST") {
            const { events } = (await readBody()) as { events: TrackingEvent[] };
            upstream.telemetry.push(...events);
          }
          json(200, {
            enabled: true,
            accepted: true,
            tracert: { spmA: 10, endpoint: `${prefix}/collect`, environment: "test" },
          });
          return;
        case `${prefix}/collect`: {
          const { batch } = (await readBody()) as { batch: (TrackingEvent & { id: string })[] };
          upstream.tracert.push(...batch);
          json(200, {
            schema_version: 1,
            request_id: "fixture",
            results: batch.map(({ id }, index) => ({ id, index, status: "accepted" })),
          });
          return;
        }
        default:
          json(404, {});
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

test.use({ locale: "zh-CN" });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
async function visit(page: Page, signedIn = true) {
  await page.clock.setFixedTime(new Date(at));
  await page.goto("/alpha/explore");
  await expect(button(page, signedIn ? "Sign out" : "Sign in")).toBeVisible();
}

test("reads billing from the shared session, publishes workspace changes and calls the cap upstream", async ({
  page,
  upstream,
}) => {
  await visit(page);
  await expect(label(page, "Billing capability")).toHaveText("true");
  await expect(label(page, "Models capability")).toHaveText("true");
  await button(page, "Read summary").click();
  await expect(label(page, "Billing summary")).toHaveText(
    JSON.stringify({
      ok: true,
      data: {
        available: true,
        plan: "plus",
        balance: "11.25",
        mediaEntitlement: "included",
        quota: { window: "5h", remainingPercent: 75, resetsAt: null },
      },
    }),
  );
  expect(upstream.summaryCalls).toEqual([""]);
  await button(page, "Read resolution cap").click();
  await expect(label(page, "Resolution cap")).toHaveText('{"ok":true,"data":{"cap":"2K"}}');
  expect(upstream.resolutionCalls).toEqual(["vendor/model?x=1"]);
  const changes = Number(await label(page, "Catalog changes").textContent());
  await page.getByRole("combobox", { name: "Workspace" }).selectOption("studio");
  await expect(label(page, "Billing summary changed")).toContainText('"plan":"pro"');
  await expect(label(page, "Catalog changes")).toHaveText(String(changes + 1));
  await button(page, "Refresh summary").click();
  await expect(label(page, "Billing summary")).toContainText('"plan":"pro"');
  expect(upstream.summaryCalls).toEqual(["", "?refresh=true", "?refresh=true"]);
});

test("reports all four model catalog statuses and preserves upstream defaults", async ({
  page,
  upstream,
}) => {
  await visit(page);
  await button(page, "List models").click();
  await expect(label(page, "Model catalog")).toHaveText(
    JSON.stringify({
      ok: true,
      data: {
        status: "ready",
        gateway: "mock",
        models: [
          {
            id: "fixture:a",
            provider: "fixture",
            modelId: "a",
            label: "Image A",
            kind: "image",
            enabled: true,
          },
          {
            id: "fixture:b",
            provider: "fixture",
            modelId: "b",
            label: "Video B",
            kind: "video",
            enabled: true,
          },
        ],
        defaults,
      },
    }),
  );
  await button(page, "Refresh video models").click();
  await expect(label(page, "Model catalog")).toHaveText(
    JSON.stringify({
      ok: true,
      data: {
        status: "ready",
        gateway: "mock",
        models: [
          {
            id: "fixture:b",
            provider: "fixture",
            modelId: "b",
            label: "Video B",
            kind: "video",
            enabled: true,
          },
        ],
        defaults,
      },
    }),
  );
  upstream.modelRows = [];
  await button(page, "Refresh video models").click();
  await expect(label(page, "Model catalog")).toContainText('"status":"empty"');
  upstream.catalogStatus = 401;
  await button(page, "Refresh video models").click();
  await expect(label(page, "Model catalog")).toContainText('"status":"auth-required"');
  upstream.catalogStatus = 503;
  await button(page, "Refresh video models").click();
  await expect(label(page, "Model catalog")).toContainText('"status":"unavailable"');
  expect(upstream.modelsCalls).toEqual(["", ...Array<string>(4).fill("?refresh=true")]);
});

for (const signedIn of [true, false]) {
  test(`opens attributed pricing and applies handoff binding for ${signedIn ? "a signed-in user" : "a guest"}`, async ({
    page,
    upstream,
  }) => {
    upstream.signedIn = signedIn;
    await visit(page, signedIn);
    if (!signedIn) {
      await button(page, "Read summary").click();
      await expect(label(page, "Billing summary")).toContainText('"available":false');
    }
    await expect
      .poll(() => upstream.tracert.some(({ event }) => event === "session_start"))
      .toBe(true);
    await button(page, "Open campaign checkout").click();
    await expect(page).toHaveTitle("Pricing");
    const params = new URL(page.url()).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      targetPath: "/zh/pricing",
      ...(signedIn && { requireAuth: "1", expectedAppUserId: "billing-user" }),
      od_origin: "fixture-alpha",
      od_entry_source: "openmotion_manage_subscription",
      od_entry_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      od_entry_at: at,
      utm_source: "fixture-alpha",
      utm_medium: "banner",
      utm_campaign: "black_friday_2026",
    });
    expect(upstream.handoffs).toEqual([new URL(page.url()).search]);
    await expect
      .poll(() => upstream.telemetry)
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "ui_click",
            properties: expect.objectContaining({
              element: "open_pricing",
              campaign_id: "black_friday_2026",
              entry_id: params.get("od_entry_id"),
            }),
          }),
        ]),
      );
    await expect
      .poll(() => upstream.tracert)
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "ui_click",
            properties: expect.objectContaining({
              product: "fixture-alpha",
              campaign_id: "black_friday_2026",
              entry_id: params.get("od_entry_id"),
            }),
          }),
        ]),
      );
  });
}

test("denies an unlisted checkout origin and hands off a configured billing console", async ({
  page,
  upstream,
}) => {
  await visit(page);
  await button(page, "Open untrusted checkout").click();
  await expect(label(page, "Checkout result")).toContainText('"code":"POLICY_DENIED"');
  await expect(page).toHaveURL(/\/alpha\/explore$/u);
  expect(upstream.handoffs).toHaveLength(0);
  await button(page, "Open billing console").click();
  await expect(page).toHaveTitle("Pricing");
  expect(new URL(page.url()).searchParams.get("targetPath")).toBe("/cloud/dashboard?billing=plan");
});

test("opens the upgrade dialog and refreshes billing after returning to the shell", async ({
  page,
  upstream,
}) => {
  upstream.campaignEndsAt = "2026-11-21T23:00:00Z";
  await visit(page);
  await button(page, "Open upgrade dialog").click();
  const dialog = page.getByRole("dialog", { name: "Upgrade your plan" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "View plans" }).click();
  await expect(page).toHaveTitle("Pricing");
  const params = new URL(page.url()).searchParams;
  expect(params.has("utm_campaign")).toBe(false);
  upstream.plan = "pro";
  await page.goBack();
  await expect(page).toHaveURL(/\/alpha\/explore$/u);
  await expect.poll(() => upstream.summaryCalls).toContain("?refresh=true");
  await button(page, "Read summary").click();
  await expect(label(page, "Billing summary")).toContainText('"plan":"pro"');
  await expect
    .poll(() => upstream.telemetry)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "entitlement_refresh_result",
          properties: expect.objectContaining({
            outcome: "success",
            hook_id: "studio_res_gate",
            entry_id: params.get("od_entry_id"),
            plan_before: "plus",
            plan_after: "pro",
            gate_reason: "resolution_locked",
          }),
        }),
      ]),
    );
});

test("sends sign-in through the session provider with the upgrade return path", async ({
  page,
  upstream,
}) => {
  upstream.signedIn = false;
  await visit(page, false);
  await button(page, "Open sign-in dialog").click();
  const dialog = page.getByRole("dialog", { name: "Sign in to continue" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/alpha\/explore\?after=sign-in$/u);
  expect(upstream.login[0]?.get("hook_id")).toBe("private_link_gate");
  expect(upstream.login[0]?.get("entry_id")).toMatch(/^[0-9a-f-]{36}$/u);
});

for (const signedIn of [false, true]) {
  test(`keeps the failed handoff page for ${signedIn ? "a signed-in user" : "a guest"}`, async ({
    page,
    upstream,
  }) => {
    upstream.signedIn = signedIn;
    const attempts: URL[] = [];
    await page.route("**/auth/upgrade-handoff?*", (route) => {
      attempts.push(new URL(route.request().url()));
      return route.fulfill({
        status: 503,
        contentType: "text/html",
        body: "<title>Fixture handoff unavailable</title>",
      });
    });
    await visit(page, signedIn);
    await button(page, "Open campaign checkout").click();
    await expect(page).toHaveTitle("Fixture handoff unavailable");
    expect(attempts).toHaveLength(1);
    const params = attempts[0]!.searchParams;
    expect(params.get("targetPath")).toBe("/zh/pricing");
    expect(params.get("expectedAppUserId")).toBe(signedIn ? "billing-user" : null);
    expect(params.get("requireAuth")).toBe(signedIn ? "1" : null);
  });
}

test("uses the handoff when the account probe is unavailable", async ({ page, upstream }) => {
  upstream.signedIn = false;
  await page.route("**/account/summary*", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/alpha/explore");
  await button(page, "Open campaign checkout").click();
  await expect(page).toHaveTitle("Pricing");
  expect(upstream.handoffs).toHaveLength(1);
  expect(new URLSearchParams(upstream.handoffs[0]).get("targetPath")).toBe("/zh/pricing");
});

test("opens public pricing when the service disables handoff", async ({ page, upstream }) => {
  await page.route("**/account/summary*", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        authMode: "oidc",
        upgradeHandoffEnabled: false,
        user: { id: "fixture-user", appUserId: "billing-user" },
      },
    }),
  );
  await page.route("https://pricing.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Direct pricing</title>" }),
  );
  await visit(page);
  await button(page, "Open campaign checkout").click();
  await expect(page).toHaveTitle("Direct pricing");
  expect(new URL(page.url()).pathname).toBe("/zh/pricing/");
  expect(upstream.handoffs).toHaveLength(0);
});

for (const change of [
  { name: "workspace", workspace: 1 },
  { name: "account", accountId: "second-user" },
]) {
  test(`refreshes billing without comparing plans after the ${change.name} changes`, async ({
    page,
    upstream,
  }) => {
    await visit(page);
    await button(page, "Open upgrade dialog").click();
    await button(page, "View plans").click();
    await expect(page).toHaveTitle("Pricing");
    const entryId = new URL(page.url()).searchParams.get("od_entry_id");
    Object.assign(upstream, change, { plan: "max" });
    await page.goBack();
    await expect.poll(() => upstream.summaryCalls).toContain("?refresh=true");
    await button(page, "Read summary").click();
    await expect(label(page, "Billing summary")).toContainText('"plan":"max"');
    await expect
      .poll(() => upstream.telemetry.filter(({ event }) => event === "session_start").length)
      .toBeGreaterThan(1);
    const comparisons = upstream.telemetry.filter(
      ({ event, properties }) =>
        event === "entitlement_refresh_result" &&
        properties.entry_id === entryId &&
        properties.plan_after !== undefined,
    );
    expect(comparisons).toEqual([]);
  });
}

test("opens an attributed checkout in a detached tab while the embedded shell loads the campaign", async ({
  context,
  page,
  upstream,
}) => {
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/__od/campaigns", async (route) => {
    requested.resolve();
    await release.promise;
    await route.fallback();
  });
  await page.route("**/fixture-embed", (route) =>
    route.fulfill({ contentType: "text/html", body: '<iframe src="/alpha/explore"></iframe>' }),
  );
  await page.clock.setFixedTime(new Date(at));
  await page.goto("/fixture-embed");
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await requested.promise;
  const [popup] = await Promise.all([
    context.waitForEvent("page"),
    frame.getByRole("button", { name: "Open campaign checkout" }).click(),
  ]);
  const openedBeforeResponse = popup.url();
  release.resolve();
  await expect(popup).toHaveTitle("Pricing");
  const params = new URL(popup.url()).searchParams;
  expect(params.get("utm_campaign")).toBe("black_friday_2026");
  expect(openedBeforeResponse).toBe("about:blank");
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  expect(upstream.handoffs).toHaveLength(1);
  await expect(page).toHaveURL(/\/fixture-embed$/u);
});
