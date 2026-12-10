import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, get, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import { observeRequest } from "./request-observation.ts";

const registry = { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] };

async function observed(
  options: Partial<GatewayOptions>,
  run: (base: string, events: () => Record<string, unknown>[]) => Promise<void>,
) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const app = createGateway({ registry, ...options });
  const handle = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((incoming, response) => {
    observeRequest(incoming, response, undefined);
    return handle(incoming, response);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () =>
      log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>),
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    log.mockRestore();
  }
}

function request(url: string, headers: IncomingHttpHeaders = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    get(url, { headers }, (response) => {
      response.resume();
      response.once("end", resolve);
      response.once("error", reject);
    }).once("error", reject);
  });
}

it("records independent intent, actual matches and upstream status without raw input", async () => {
  await observed(
    {
      motionStore: "/unused",
      fetch: async () => new Response(null, { status: 404 }),
    },
    async (base, events) => {
      const cases = [
        ["/healthz", "shell", "gateway.health", "gateway.health", true, 200, null],
        ["/settings/account", "shell", "shell.document", "unmatched", false, 404, null],
        ["/models/flux/v1", "motion_web", "shell.document", "unmatched", false, 404, null],
        [
          "/Motion/editor/FAKE_PRIVATE_ID",
          "motion_web",
          "shell.document",
          "unmatched",
          false,
          404,
          null,
        ],
        [
          "/motion/editor/FAKE%20PRIVATE_ID",
          "motion_web",
          "shell.document",
          "unmatched",
          false,
          404,
          null,
        ],
        ["/motion/unknown/FAKE_PRIVATE_ID", "motion_web", null, "unmatched", false, 404, null],
        ["/api/motion/projects/FAKE_PRIVATE_ID", "motion_api", null, "proxy.api", true, 404, 404],
        ["/api/unregistered/FAKE_PRIVATE_ID", "product_api", null, "unmatched", false, 404, null],
        ["/__od/motion/FAKE_PRIVATE_ID/entry.js", "assets", null, "unmatched", false, 404, null],
        ["/mcp/", "mcp", "proxy.mcp", "proxy.mcp", true, 404, 404],
        ["/__od/unknown/FAKE_PRIVATE_ID", "shell", null, "unmatched", false, 404, null],
      ] as const;
      for (const [
        index,
        [path, group, expected, route, matched, status, upstream],
      ] of cases.entries()) {
        await request(`${base}${path}?token=FAKE_PRIVATE_ID`, {
          host: "apps-test.powerformer.net",
          "user-agent": "FAKE_PRIVATE_ID",
          cookie: "session=FAKE_PRIVATE_ID",
        });
        await vi.waitFor(() => expect(events()).toHaveLength(index + 1));
        const event = events()[index];
        expect(JSON.stringify(event)).not.toMatch(/FAKE|PRIVATE_ID/);
        expect(event).toMatchObject({
          event: "http_request_completed",
          host_group: "apps",
          status,
          upstream_status: upstream,
          route_namespace: group,
          expected_route_id: expected,
          route_id: route,
          route_matched: matched,
          outcome: "completed",
        });
      }
    },
  );
});

it("marks handlers before async document errors and distinguishes preview and drain responses", async () => {
  const shellDir = await mkdtemp(join(tmpdir(), "gateway-observed-"));
  await writeFile(join(shellDir, "index.html"), "<html><body>fixture</body></html>");
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  let draining = false;
  try {
    await observed(
      {
        deployment: "test",
        shellDir,
        isDraining: () => draining,
        campaignClock: () => {
          throw new Error("fixture");
        },
        prFrontendPreview: async () => new Response("preview"),
      },
      async (base, events) => {
        await request(`${base}/motion/editor/project`, { host: "apps-test.powerformer.net" });
        await request(`${base}/__od/preview/index.html`, {
          host: "od-pr-123.test.powerformer.net",
        });
        draining = true;
        await request(`${base}/__od/registry`);
        expect(events()).toMatchObject([
          { route_id: "shell.document", route_matched: true, status: 500 },
          { route_id: "preview.frontend", route_matched: true, host_group: "preview", status: 200 },
          {
            route_id: "gateway.draining",
            route_matched: true,
            expected_route_id: "gateway.registry",
            status: 503,
          },
        ]);
      },
    );
  } finally {
    errorLog.mockRestore();
    await rm(shellDir, { recursive: true, force: true });
  }
});

it("keeps actual async route and distinguishes a client abort before headers", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await observed(
    {
      deployment: "test",
      testFeature: async () => {
        entered.resolve();
        await release.promise;
        return { value: false, reason: "DISABLED" };
      },
    },
    async (base, events) => {
      const client = get(`${base}${FEATURE_PROBE_PATH}`);
      client.on("error", () => {});
      await entered.promise;
      client.destroy();
      try {
        await vi.waitFor(() =>
          expect(events()).toMatchObject([
            { route_id: "gateway.feature", route_matched: true, outcome: "aborted", status: null },
          ]),
        );
      } finally {
        release.resolve();
      }
    },
  );
});

it("attributes an upstream timeout and response stream error", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await observed(
      {
        upstreamTimeoutMs: 20,
        fetch: async (req) => {
          if (new URL(req.url).pathname.endsWith("/timeout"))
            return new Promise<Response>((_, reject) =>
              req.signal.addEventListener("abort", () => reject(new Error("deadline")), {
                once: true,
              }),
            );
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("start"));
                setTimeout(() => controller.error(new Error("fixture stream failure")), 10);
              },
            }),
          );
        },
      },
      async (base, events) => {
        await request(`${base}/api/motion/timeout`);
        await expect(request(`${base}/api/motion/stream`)).rejects.toBeInstanceOf(Error);
        await vi.waitFor(() =>
          expect(events()).toMatchObject([
            { status: 504, upstream_status: null, error_origin: "upstream", outcome: "completed" },
            { status: 200, upstream_status: 200, outcome: "stream_error", route_matched: true },
          ]),
        );
      },
    );
  } finally {
    errors.mockRestore();
  }
});
