import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, get, request as sendRequest, type IncomingHttpHeaders } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import { VISITOR_CONSENT_PATH } from "../../../registry/visitor-consent.ts";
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
      log.mock.calls.map(([line]) => {
        expect(String(line)).toMatch(/^\{"schema_version":1,"event":"http_request_completed",/u);
        return JSON.parse(String(line)) as Record<string, unknown>;
      }),
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    log.mockRestore();
  }
}

function request(
  url: string,
  headers: IncomingHttpHeaders = {},
  method = "GET",
): Promise<IncomingHttpHeaders> {
  return new Promise((resolve, reject) => {
    sendRequest(url, { headers, method }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.headers));
      response.once("error", reject);
    })
      .once("error", reject)
      .end();
  });
}

it("emits a privacy-minimized completed event with a bounded host", async () => {
  await observed({}, async (base, events) => {
    await request(`${base}/healthz?token=FAKE_PRIVATE_ID`, {
      host: "apps-test.powerformer.net",
      "user-agent": "FAKE_PRIVATE_ID",
      cookie: "session=FAKE_PRIVATE_ID",
    });
    await vi.waitFor(() => expect(events()).toHaveLength(1));
    expect(JSON.stringify(events())).not.toContain("FAKE_PRIVATE_ID");
    expect(events()).toMatchObject([
      {
        event: "http_request_completed",
        route_id: "gateway.health",
        route_matched: true,
        route_namespace: "shell",
        expected_route_id: "gateway.health",
        host_group: "apps",
        method: "GET",
        status: 200,
        outcome: "completed",
        identity_coverage: "not_collected",
      },
    ]);
  });
});

it("distinguishes a client abort before headers", async () => {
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

it.each(["disconnect", "stream_error"])("finalizes pipelined responses on %s", async (scenario) => {
  const entered = Promise.withResolvers<void>();
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  let calls = 0;
  await observed(
    {
      fetch: async () => {
        calls += 1;
        if (calls === 2) entered.resolve();
        return calls === 1 ? first.promise : second.promise;
      },
    },
    async (base, events) => {
      const client = connect(Number(new URL(base).port), "127.0.0.1");
      client.on("error", () => {});
      try {
        await once(client, "connect");
        client.write(
          "GET /api/motion/first HTTP/1.1\r\nHost: localhost\r\n\r\nGET /api/motion/second HTTP/1.1\r\nHost: localhost\r\n\r\n",
        );
        await entered.promise;
        if (scenario === "disconnect") client.destroy();
        else {
          let body = "";
          client.on("data", (chunk: Buffer) => {
            body += chunk.toString();
          });
          first.resolve(new Response("first"));
          const ready = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
          second.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode("second-stream"));
                  ready.resolve(controller);
                },
              }),
            ),
          );
          const controller = await ready.promise;
          await vi.waitFor(() => {
            if (!body.includes("second-stream"))
              throw new Error("waiting for second response body");
          });
          controller.error(new Error("fixture stream failure"));
        }
        const expected =
          scenario === "disconnect"
            ? [
                { outcome: "aborted", status: null },
                { outcome: "aborted", status: null },
              ]
            : [
                { outcome: "completed", status: 200 },
                { outcome: "stream_error", status: 200 },
              ];
        await vi.waitFor(() => expect(events()).toMatchObject(expected));
      } finally {
        client.destroy();
        first.resolve(new Response("fixture"));
        second.resolve(new Response("fixture"));
      }
    },
  );
});

it("records actual handler matches without making unknown routes or upstream failures look successful", async () => {
  await observed(
    {
      motionStore: "/unused",
      upstreamTimeoutMs: 20,
      fetch: async (req) =>
        new URL(req.url).pathname.endsWith("/timeout")
          ? new Promise<Response>((_, reject) =>
              req.signal.addEventListener("abort", () => reject(new Error("deadline")), {
                once: true,
              }),
            )
          : new Response(null, { status: 404 }),
    },
    async (base, events) => {
      for (const path of [
        "/motion/editor/FAKE_PRIVATE_ID",
        "/api/motion/projects/FAKE_PRIVATE_ID",
        "/api/disabled/FAKE_PRIVATE_ID",
        "/__od/motion/FAKE_PRIVATE_ID/entry.js",
        "/api/motion/timeout",
      ])
        await request(base + path);
      expect(JSON.stringify(events())).not.toContain("FAKE_PRIVATE_ID");
      const keys = "route_id route_matched status upstream_status error_origin".split(" ");
      expect(events().map((e) => keys.map((key) => e[key]))).toEqual([
        ["unmatched", false, 404, null, "gateway"],
        ["proxy.api", true, 404, 404, "upstream"],
        ["unmatched", false, 404, null, "gateway"],
        ["unmatched", false, 404, null, "gateway"],
        ["proxy.api", true, 504, null, "upstream"],
      ]);
      expect(events()[0]).toMatchObject({
        route_namespace: "motion_web",
        expected_route_id: "shell.document",
      });
    },
  );
});

it("attributes document errors, static assets, preview and drain to their handlers", async () => {
  const shellDir = await mkdtemp(join(tmpdir(), "gateway-observed-"));
  await writeFile(join(shellDir, "index.html"), "<html><body>fixture</body></html>");
  await mkdir(join(shellDir, "assets"));
  await writeFile(join(shellDir, "assets/app-12345678.js"), "fixture");
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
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
        for (const path of [
          "/motion/editor/project",
          "/assets/app-12345678.js",
          "/assets/missing-12345678.js",
        ])
          await request(base + path);
        await request(base + "/__od/preview/index.html", {
          host: "od-pr-123.test.powerformer.net",
        });
        draining = true;
        await request(base + "/__od/registry");
        const keys = "route_id route_matched status route_namespace expected_route_id".split(" ");
        expect(events().map((e) => keys.map((key) => e[key]))).toEqual([
          ["shell.document", true, 500, "motion_web", "shell.document"],
          ["shell.asset", true, 200, "assets", null],
          ["unmatched", false, 404, "assets", null],
          ["preview.frontend", true, 200, "preview", null],
          ["gateway.draining", true, 503, "shell", "gateway.registry"],
        ]);
      },
    );
  } finally {
    errors.mockRestore();
    await rm(shellDir, { recursive: true, force: true });
  }
});

it("correlates response and upstream with a gateway-generated ID and only bounded classification evidence", async () => {
  let forwarded: string | null = null;
  await observed(
    {
      fetch: async (req) => {
        forwarded = req.headers.get("x-od-request-id");
        return new Response("fixture", { headers: { "X-OD-Request-Id": "FAKE_UPSTREAM_ID" } });
      },
    },
    async (base, events) => {
      const headers = await request(base + "/api/motion/projects/FAKE_PRIVATE_ID", {
        "user-agent": "curl/8.0",
        "x-od-client-type": "cli",
        "x-od-client-family": "FAKE_PRIVATE_ID",
        "x-od-request-id": "FAKE_INCOMING_ID",
      });
      await vi.waitFor(() => expect(events()).toHaveLength(1));
      const id = headers["x-od-request-id"];
      expect(id).toMatch(/^[0-9a-f-]{36}$/u);
      expect(forwarded).toBe(id);
      expect(events()[0]).toMatchObject({
        request_id: id,
        client_type: "api_other",
        client_evidence: "heuristic",
        client_claimed: "cli",
        client_family_claimed: "other",
        classification_conflict: true,
      });
      expect(JSON.stringify(events())).not.toContain("FAKE_");
    },
  );
});

it("never logs the synthetic gate or either consent cookie even when active", async () => {
  const origin = "https://apps-test.powerformer.net";
  const gate = randomBytes(32).toString("hex");
  await observed({ deployment: "test", visitorConsent: { origin, gate } }, async (base, events) => {
    const headers = {
      host: new URL(origin).host,
      origin,
      "sec-fetch-site": "same-origin",
      "x-od-synthetic-consent": gate,
      "x-od-consent-action": "accept",
    };
    const accepted = await request(base + VISITOR_CONSENT_PATH, headers, "POST");
    const cookies = accepted["set-cookie"] ?? [];
    expect(cookies.length).toBe(2);
    const pairs = cookies.map((cookie) => cookie.split(";")[0] ?? "");
    await request(
      base + VISITOR_CONSENT_PATH,
      {
        ...headers,
        "x-od-consent-action": "bootstrap",
        cookie: pairs.join("; "),
      },
      "POST",
    );
    await request(
      base + VISITOR_CONSENT_PATH,
      {
        ...headers,
        "x-od-synthetic-consent": "",
        cookie: pairs.join("; "),
      },
      "POST",
    );
    await request(base + "/healthz", { ...headers, cookie: pairs.join("; ") });
    await vi.waitFor(() => expect(events()).toHaveLength(4));
    const logs = JSON.stringify(events());
    expect(logs.includes(gate)).toBe(false);
    expect(pairs.every((pair) => !logs.includes(pair.split("=")[1] ?? ""))).toBe(true);
    expect(events().slice(0, 2)).toMatchObject([
      { route_id: "gateway.visitor_consent", route_matched: true, status: 200 },
      { route_id: "gateway.visitor_consent", route_matched: true, status: 200 },
    ]);
  });
});
