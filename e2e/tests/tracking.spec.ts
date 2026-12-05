import { createServer } from "node:http";
import { productApiPrefix } from "@opendesignai/contracts";
import { expect, test as base, type Page } from "@playwright/test";
import registry from "../registry.json" with { type: "json" };
import { shellEvents } from "./helpers.ts";

const product = "alpha";
const prefix = `${productApiPrefix(product)}/fixture-telemetry`;
const service = new URL(registry.products.find(({ name }) => name === product)!.serviceUrl!);
const legacyKey = "openmotion:tracking:device_id";
const device = "existing-browser-device";
const currentKey = "od.shell.v1.device-id";
const consentKey = "od.shell.v1.tracking-consent";

type Event = { event: string; event_id: string; properties: Record<string, unknown> };
type Batch = { device_id: string; events: Event[] };
type TracertEvent = {
  event: string;
  id: string;
  identity: { device_id: string; anonymous_id: string };
  properties: { product: string };
};

const test = base.extend<{
  fake: {
    configuration: Record<string, unknown>;
    batches: Batch[];
    tracert: TracertEvent[];
    diagnostics: unknown[];
    sentry: string[];
    configurationReads: number;
  };
}>({
  fake: async ({ baseURL }, run) => {
    if (!baseURL) throw new Error("The tracking test requires a shell URL");
    const fake = {
      configuration: { enabled: true },
      batches: [] as Batch[],
      tracert: [] as TracertEvent[],
      diagnostics: [] as unknown[],
      sentry: [] as string[],
      configurationReads: 0,
    };
    const server = createServer(async (request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.method === "GET" && request.url === `${prefix}/tracking`) {
        fake.configurationReads += 1;
        response.end(JSON.stringify(fake.configuration));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks).toString("utf8");
      if (request.url?.startsWith(`${prefix}/api/42/envelope/`)) {
        fake.sentry.push(body);
        response.end("{}");
        return;
      }
      const data: unknown = body ? JSON.parse(body) : null;
      response.statusCode = 202;
      if (request.url === `${prefix}/tracking`) {
        fake.batches.push(data as Batch);
      } else if (request.url === `${prefix}/collect`) {
        const { batch } = data as { batch: TracertEvent[] };
        fake.tracert.push(...batch);
        response.end(
          JSON.stringify({
            schema_version: 1,
            request_id: "fixture",
            results: batch.map(({ id }, index) => ({ id, index, status: "accepted" })),
          }),
        );
        return;
      } else if (request.url === `${prefix}/diagnostics/events`) {
        fake.diagnostics.push(data);
      } else {
        response.statusCode = 404;
      }
      response.end(JSON.stringify({ ok: true, accepted: true }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(Number(service.port), service.hostname, resolve);
    });
    try {
      await run(fake);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  },
});

async function configureRegistry(page: Page, telemetry?: object) {
  await page.route("**/__od/registry", async (route) => {
    const response = await route.fetch();
    const settings = (await response.json()) as {
      products: { name: string; features?: Record<string, boolean> }[];
    };
    const alpha = settings.products.find(({ name }) => name === product);
    if (alpha) alpha.features = { ...alpha.features, trackingProbe: true };
    await route.fulfill({ json: { ...settings, services: { product: prefix }, telemetry } });
  });
  await page.route("**/after-tracking", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>After tracking</title>",
    }),
  );
}

test.describe("tracking@1 browser delivery", () => {
  test("flushes on pagehide, migrates the old device id and sends only allowlisted data", async ({
    browser,
    baseURL,
    fake,
  }) => {
    if (!baseURL) throw new Error("The tracking test requires a shell URL");
    const context = await browser.newContext({
      baseURL,
      storageState: {
        cookies: [],
        origins: [{ origin: baseURL, localStorage: [{ name: legacyKey, value: device }] }],
      },
    });
    try {
      const page = await context.newPage();
      await configureRegistry(page);
      fake.configuration = {
        enabled: true,
        allowlistEnabled: true,
        tracert: { spmA: 10, endpoint: `${prefix}/collect`, environment: "test" },
      };
      await page.goto("/alpha");
      const receipt = page.getByLabel("Tracking receipt");
      await page.getByRole("button", { name: "Track event outside the cloud allowlist" }).click();
      await expect(receipt).toHaveText("false");
      await page.getByRole("button", { name: "Track unknown property" }).click();
      await expect(receipt).toHaveText("INVALID_PARAMS");
      await page.getByRole("button", { name: "Track allowed event" }).click();
      await expect(receipt).toHaveText("true");
      expect(fake.batches).toEqual([]);

      await page.goto("/after-tracking");
      await expect.poll(() => fake.batches.length).toBe(1);
      await expect.poll(() => fake.tracert.length).toBeGreaterThan(0);
      expect(fake.batches).toHaveLength(1);
      expect(fake.batches[0]?.device_id).toBe(device);
      expect(fake.batches[0]?.events).toEqual([
        expect.objectContaining({
          event: "unhandled_error",
          properties: { error_name: "TypeError" },
        }),
      ]);
      expect(fake.tracert).toEqual([
        expect.objectContaining({
          event: "unhandled_error",
          id: fake.batches[0]?.events[0]?.event_id,
          identity: expect.objectContaining({ device_id: device, anonymous_id: device }),
          properties: expect.objectContaining({ product: "fixture-alpha" }),
        }),
      ]);
      expect((await context.storageState()).origins[0]?.localStorage).toEqual(
        expect.arrayContaining([
          { name: legacyKey, value: device },
          { name: currentKey, value: device },
        ]),
      );
    } finally {
      await context.close();
    }
  });

  test("honors an opted-out preference before fetching or reporting", async ({
    browser,
    baseURL,
    fake,
  }) => {
    if (!baseURL) throw new Error("The tracking test requires a shell URL");
    const context = await browser.newContext({
      baseURL,
      storageState: {
        cookies: [],
        origins: [{ origin: baseURL, localStorage: [{ name: consentKey, value: "off" }] }],
      },
    });
    try {
      const page = await context.newPage();
      await configureRegistry(page);
      await page.goto("/alpha");
      await page.getByRole("button", { name: "Track allowed event" }).click();
      await expect(page.getByLabel("Tracking receipt")).toHaveText("false");
      await page.goto("/after-tracking");
      expect(fake.configurationReads).toBe(0);
      expect(fake.batches).toEqual([]);
      expect(fake.tracert).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("E4 resumes both transports after cross-tab opt-out, opt-in and reload", async ({
    context,
    page,
    fake,
  }) => {
    const otherTab = await context.newPage();
    await configureRegistry(page);
    await configureRegistry(otherTab);
    fake.configuration = {
      enabled: true,
      allowlistEnabled: true,
      tracert: { spmA: 10, endpoint: `${prefix}/collect`, environment: "test" },
    };
    await otherTab.goto("/after-tracking");
    const writer = await context.newCDPSession(otherTab);
    const storageId = { securityOrigin: new URL(otherTab.url()).origin, isLocalStorage: true };
    await page.goto("/alpha");
    const track = page.getByRole("button", { name: "Track allowed event" });
    const receipt = page.getByLabel("Tracking receipt");
    await track.click();
    await expect(receipt).toHaveText("true");

    await writer.send("DOMStorage.setDOMStorageItem", { storageId, key: consentKey, value: "off" });
    await track.click();
    await expect(receipt).toHaveText("false");
    await writer.send("DOMStorage.setDOMStorageItem", {
      storageId,
      key: "tracert:v1:10:test:default:consent",
      value: "denied",
    });
    await writer.send("DOMStorage.setDOMStorageItem", { storageId, key: consentKey, value: "on" });

    await page.reload();
    await track.click();
    await expect(receipt).toHaveText("true");
    await page.goto("/after-tracking");

    await expect
      .poll(() => fake.batches)
      .toEqual([
        {
          device_id: expect.any(String),
          events: [expect.objectContaining({ event: "unhandled_error" })],
        },
      ]);
    await expect
      .poll(() => fake.tracert)
      .toEqual([
        expect.objectContaining({
          event: "unhandled_error",
          id: fake.batches[0]?.events[0]?.event_id,
        }),
      ]);
    const { origins } = await context.storageState();
    const nonShellConsent = origins
      .flatMap(({ localStorage }) => localStorage)
      .filter(({ name }) => !name.startsWith("od.shell.v1.") && name.includes("consent"));
    expect(nonShellConsent).toEqual([]);
  });

  test("reports shell events and sends an unchecked traversal without URL data", async ({
    page,
    fake,
  }) => {
    await configureRegistry(page);
    fake.configuration = { enabled: true, allowlistEnabled: false };
    await page.goto("/alpha");
    await expect(page.getByRole("button", { name: "Track allowed event" })).toBeVisible();
    await page.evaluate(() => {
      setTimeout(() => {
        throw new TypeError("private value");
      }, 0);
      history.pushState(null, "", "/alpha?private=value");
      history.back();
    });
    await expect
      .poll(async () =>
        (await shellEvents(page)).some(({ type }) => type === "traversal-without-index"),
      )
      .toBe(true);
    await page.goto("/after-tracking");
    await expect
      .poll(() => fake.diagnostics)
      .toEqual([
        {
          errors: expect.arrayContaining([
            expect.objectContaining({ kind: "unhandled_error", message: "TypeError" }),
            expect.objectContaining({
              kind: "traversal-without-index",
              message: "from_has_index=false to_has_index=true",
            }),
          ]),
        },
      ]);
    await expect
      .poll(() => fake.batches.flatMap(({ events }) => events.map(({ event }) => event)))
      .toEqual(["session_start", "unhandled_error"]);
    expect(JSON.stringify(fake.batches)).not.toContain("private");
  });

  test("sends a sanitized Sentry error using registry settings", async ({
    page,
    baseURL,
    fake,
  }) => {
    const dsn = new URL(`${prefix}/42`, baseURL);
    dsn.username = "fixturepublic";
    await configureRegistry(page, {
      sentry: { dsn: dsn.href, environment: "e2e", release: "shell-test" },
    });
    await page.goto("/alpha?private=fixture");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      setTimeout(() => {
        throw new TypeError("private-message-fixture");
      }, 0);
    });
    await expect.poll(() => fake.sentry.length).toBe(1);
    const envelope = fake.sentry[0] ?? "";
    expect(envelope).toContain('"environment":"e2e"');
    expect(envelope).toContain('"release":"shell-test"');
    expect(envelope).toContain('"type":"TypeError"');
    expect(envelope).not.toContain("private-message-fixture");
    expect(envelope).not.toContain("private=fixture");
  });
});
