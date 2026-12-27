import { createServer } from "node:http";
import { productApiPrefix, toPublicRegistry } from "@opendesignai/contracts";
import { expect, test as base, type Page } from "@playwright/test";
import registry from "../registry.json" with { type: "json" };

// The pinned Motion event schema accepts only this campaign_id.
export const trackedCampaignId = "black_friday_2026";
const prefix = `${productApiPrefix("alpha")}/fixture-billing`;
const auth = `${prefix}/auth`;
const service = new URL(registry.products.find(({ name }) => name === "alpha")!.serviceUrl!);
export const at = "2026-11-22T00:00:00.000Z";
const existingToken = { id: "existing-token", name: "Test runner", tokenPrefix: "test-prefix" };
const connection = {
  clientId: "local/client",
  clientName: "Local editor",
  redirectHost: "localhost",
};
const media = [
  { provider: "fixture", modelId: "a", label: "Image A", modality: "image" },
  { provider: "fixture", modelId: "b", label: "Video B", modality: "video" },
];
export const defaults = { image: "fixture:a", video: "fixture:b" };
const workspaces = [
  { id: "personal", name: "Personal", role: "owner" },
  { id: "studio", name: "Studio", role: "editor" },
];

type TrackingEvent = { event: string; properties: Record<string, unknown> };

type Upstream = {
  signedIn: boolean;
  upgradeHandoffEnabled: boolean;
  accountId: string;
  appUserId: string;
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
  pricing: string;
  tokens: (typeof existingToken)[];
  connections: (typeof connection)[];
  accessRequests: { method: string; path: string; body?: unknown }[];
};

export const test = base.extend<{ upstream: Upstream }>({
  upstream: async ({ context }, run) => {
    const upstream: Upstream = {
      signedIn: true,
      upgradeHandoffEnabled: true,
      accountId: "fixture-user",
      appUserId: "billing-user",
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
      pricing: "https://pricing.example.test/pricing/",
      tokens: [existingToken],
      connections: [connection],
      accessRequests: [],
    };
    await context.route("**/__od/registry", async (route) => {
      await route.fulfill({
        json: {
          home: registry.home,
          services: { product: prefix, auth },
          links: {
            ...registry.links,
            pricing: upstream.pricing,
            billingConsole: "https://console.example.test/cloud/dashboard?billing=plan",
          },
          products: toPublicRegistry(registry).products.map((entry) =>
            entry.name === "alpha"
              ? {
                  ...entry,
                  features: { ...entry.features, billingProbe: true, trackingProbe: true },
                }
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
              id: trackedCampaignId,
              window: { startsAt: "2026-11-21T18:00:00+08:00", endsAt: upstream.campaignEndsAt },
              audience: { products: ["alpha"] },
              attribution: {
                utmCampaign: "winter",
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
      const { method = "GET" } = request;
      const path = url.pathname.slice(prefix.length);
      if (path.startsWith("/tokens") || path.startsWith("/connections")) {
        const body = method === "POST" ? await readBody() : undefined;
        upstream.accessRequests.push({ method, path, ...(body !== undefined && { body }) });
        if (!upstream.signedIn) {
          json(401, {});
        } else if (method === "GET" && path === "/tokens") {
          json(200, { tokens: upstream.tokens });
        } else if (
          method === "POST" &&
          path === "/tokens" &&
          typeof (body as { name?: unknown })?.name === "string"
        ) {
          const created = {
            id: "new-token",
            name: (body as { name: string }).name,
            tokenPrefix: "new-prefix",
          };
          upstream.tokens.push(created);
          json(201, { ...created, token: "fake-once-only-value" });
        } else if (method === "DELETE" && path === "/tokens/new-token") {
          upstream.tokens = upstream.tokens.filter(({ id }) => id !== "new-token");
          json(200, { ok: true, id: "new-token" });
        } else if (method === "GET" && path === "/connections") {
          json(200, { connections: upstream.connections });
        } else if (method === "DELETE" && path === "/connections/local%2Fclient") {
          upstream.connections = [];
          json(200, { ok: true, clientId: connection.clientId, revokedTokens: 1 });
        } else {
          json(404, {});
        }
        return;
      }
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
            upgradeHandoffEnabled: upstream.upgradeHandoffEnabled,
            user: { id: upstream.accountId, appUserId: upstream.appUserId, displayName: "Alice" },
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

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
export async function visit(page: Page, signedIn = true) {
  await page.clock.setFixedTime(new Date(at));
  await page.goto("/alpha/explore");
  const name = signedIn ? /^(Sign out|退出登录)$/u : /^(Sign in|登录)$/u;
  await expect(page.getByRole("button", { name })).toBeVisible();
}
