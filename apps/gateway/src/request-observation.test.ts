import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, get, request as sendRequest, type IncomingHttpHeaders } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import {
  VISITOR_CONSENT_PATH,
  type Grant,
  type GrantStore,
} from "../../../registry/visitor-consent.ts";
import { appReleasePath } from "../../../registry/motion-delivery.ts";
import { laneGame } from "./ogsd.ts";
import { laneOptions } from "../../../scripts/lib/ogsd-fixture.ts";
import { ogsdOrigin } from "../../../registry/ogsd-game.ts";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import { finishPendingRequests, observeRequest, completionLog } from "./request-observation.ts";
import { GatewayMetrics } from "./gateway-metrics.ts";
import type { createTrafficDrillStore } from "./traffic-drill.ts";
import {
  createSyntheticSessionController,
  SYNTHETIC_SESSION_CONTROL_PATH,
  type TestSessionObservation,
  type VerifiedSession,
} from "./session-observation.ts";
import { createSyntheticVisitorKeys } from "./visitor-grants.ts";

const registry = { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] };

async function observed(
  options: Partial<GatewayOptions>,
  run: (base: string, events: () => Record<string, unknown>[]) => Promise<void>,
  drill?: Pick<ReturnType<typeof createTrafficDrillStore>, "record">,
  metrics?: GatewayMetrics,
) {
  const log = vi.spyOn(completionLog, "write").mockImplementation(() => {});
  const app = createGateway({ registry, ...options });
  const handle = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((incoming, response) => {
    observeRequest(incoming, response, { env: "test", drill }, undefined, metrics);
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
        expect(events().map((event) => event.backend)).toEqual(["motion", "motion"]);
      } finally {
        client.destroy();
        first.resolve(new Response("fixture"));
        second.resolve(new Response("fixture"));
      }
    },
  );
});

it("separates the requested surface from the handling backend without using raw labels", async () => {
  const metrics = new GatewayMetrics();
  await observed(
    {
      registry: {
        products: [...registry.products, { name: "game", serviceUrl: "http://game.internal" }],
      },
      fetch: async (req) =>
        new Response("fixture", {
          headers: {
            "Content-Type": req.url.endsWith("/events")
              ? "text/event-stream; charset=utf-8"
              : "text/plain",
          },
        }),
    },
    async (base, events) => {
      for (const path of [
        "/api/game/events",
        "/studios/game/play",
        "/api/design/private",
        "/mcp",
        "/auth/game/me",
        "/healthz",
      ])
        await request(base + path);
      expect(events().map((event) => [event.surface, event.backend, event.route_group])).toEqual([
        ["game", "game", "stream"],
        ["game", "motion", "document"],
        ["design", "gateway", "api"],
        ["other", "motion", "mcp"],
        ["game", "game", "auth"],
        ["shell", "gateway", "other"],
      ]);
      expect(metrics.render()).toContain(
        'surface="game",backend="game",route_group="stream",outcome="completed",status_class="2xx"',
      );
    },
    undefined,
    metrics,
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
        expect(events().slice(1, 3)).toMatchObject([
          { surface: "shell", route_group: "asset", status: 200 },
          { surface: "shell", route_group: "asset", status: 404 },
        ]);
        for (const path of [
          "/",
          "/settings",
          "/GAME/play",
          "/Studios/Design",
          ...["game", "design"].map((product) => appReleasePath(product) + "bundle.js"),
        ])
          await request(base + path);
        expect(
          events()
            .slice(5)
            .map(({ surface, route_group, status }) => [surface, route_group, status]),
        ).toEqual([
          ["shell", "document", 503],
          ["shell", "document", 503],
          ["game", "document", 503],
          ["design", "document", 503],
          ["game", "asset", 503],
          ["design", "asset", 503],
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

const browser = {
  host: "apps-test.powerformer.net",
  "user-agent": "Mozilla/5.0 Chrome/100.0",
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  "sec-fetch-site": "same-origin",
  accept: "text/html",
};

const observationEpoch = (time = Date.now()) => 1 + Math.floor(time / (30 * 86_400_000));

function syntheticSession() {
  const token = randomBytes(32).toString("base64url");
  const keys = {
    account: randomBytes(32),
    session: randomBytes(32),
    grant: randomBytes(32),
    visitor: randomBytes(32),
  };
  const account = randomUUID();
  const session = randomUUID();
  const digest = (purpose: keyof typeof keys, id: string, version = observationEpoch()) =>
    createHmac("sha256", keys[purpose])
      .update(JSON.stringify(["od-traffic-v1", "test", purpose, version, "motion", id]))
      .digest("hex");
  const result = (version = observationEpoch()): VerifiedSession => ({
    state: "authenticated",
    accountHash: digest("account", account, version),
    sessionHash: digest("session", session, version),
    keyVersion: version,
    accountGeneration: 1,
    checkedAtMs: Date.now(),
    expiresAtMs: Date.now() + 1_000,
  });
  let revoked = false;
  const adapter: TestSessionObservation = {
    gate: (incoming, eventTimeMs) => ({
      trustedSynthetic: true,
      grant: incoming.headers.cookie?.includes("synthetic-opt-in=yes")
        ? {
            grantHash: digest("grant", "synthetic"),
            grantKeyVersion: observationEpoch(),
            generation: 1,
            visitorHash: digest("visitor", "synthetic"),
            keyVersion: observationEpoch(eventTimeMs),
            issuedAtMs: eventTimeMs - 1,
            absoluteExpiresAtMs: eventTimeMs + 10_000,
            expiresAtMs: Date.now() + 1_000,
            accountLinkAllowed: true,
          }
        : null,
    }),
    verify: async (value, grant) =>
      value === token && !revoked ? result(grant.keyVersion) : { state: "unknown" },
  };
  return {
    adapter: { ...adapter, verify: vi.fn<TestSessionObservation["verify"]>(adapter.verify) },
    token,
    result,
    account,
    session,
    revoke: () => {
      revoked = true;
    },
    headers: { ...browser, cookie: `synthetic-opt-in=yes; om_session=${token}` },
    hashes: [digest("account", account), digest("session", session)],
  };
}

it("observes a gateway 404 using a fresh verified session without logging identity values", async () => {
  const fixture = syntheticSession();
  await observed(
    { deployment: "test", testSessionObservation: fixture.adapter },
    async (base, events) => {
      await request(base + "/motion/editor", fixture.headers);
      await vi.waitFor(() =>
        expect(events()).toMatchObject([
          { status: 404, auth_state: "authenticated", identity_coverage: "not_collected" },
        ]),
      );
      fixture.revoke();
      await request(base + "/motion/editor", fixture.headers);
      await vi.waitFor(() =>
        expect(events()).toMatchObject([
          { status: 404, auth_state: "authenticated" },
          { status: 404, auth_state: "unknown" },
        ]),
      );
      expect(fixture.adapter.verify).toHaveBeenCalledTimes(2);
      for (const value of [fixture.token, fixture.account, fixture.session, ...fixture.hashes])
        expect(JSON.stringify(events())).not.toContain(value);
    },
  );
});

it("keeps scanning, assets, program credentials and invalid or unapproved sessions outside introspection", async () => {
  const fixture = syntheticSession();
  await observed(
    { deployment: "test", testSessionObservation: fixture.adapter },
    async (base, events) => {
      const missed = [
        ["/.env", fixture.headers],
        ["/motion/editor/unknown", fixture.headers],
        ["/motion/editor.js", fixture.headers],
        ["/motion/editor", { ...fixture.headers, host: "apps.open-design.ai" }],
        ["/motion/editor", { ...fixture.headers, authorization: "synthetic-program" }],
        ["/motion/editor", { ...fixture.headers, "sec-gpc": "1" }],
        ["/motion/editor", { ...fixture.headers, dnt: "1" }],
        ["/motion/editor", { ...fixture.headers, origin: "https://invalid.example" }],
        ["/motion/editor", { ...fixture.headers, "x-od-client-type": "cli" }],
        ["/motion/editor", { ...fixture.headers, "sec-fetch-site": "cross-site" }],
        ["/motion/editor", { ...fixture.headers, cookie: `om_session=${fixture.token}` }],
        [
          "/motion/editor",
          { ...fixture.headers, cookie: "synthetic-opt-in=yes; om_session=malformed" },
        ],
        [
          "/motion/editor",
          { ...fixture.headers, cookie: `${fixture.headers.cookie}; om_session=${fixture.token}` },
        ],
      ] as const;
      for (const [path, headers] of missed) await request(base + path, headers);
      await vi.waitFor(() => expect(events()).toHaveLength(missed.length));
      expect(events().every(({ auth_state }) => auth_state === "unknown")).toBe(true);
      expect(fixture.adapter.verify).not.toHaveBeenCalled();
    },
  );
});

it("never waits for identity to finish an HTTP response, and ignores late verification", async () => {
  const fixture = syntheticSession();
  const blocked = Promise.withResolvers<VerifiedSession>();
  let signal: AbortSignal | undefined;
  await observed(
    {
      deployment: "test",
      testSessionObservation: {
        ...fixture.adapter,
        verify: (_token, _proof, abort) => {
          signal = abort;
          return blocked.promise;
        },
      },
    },
    async (base, events) => {
      try {
        const headers = await request(base + "/motion/editor", fixture.headers);
        expect(headers["set-cookie"]).toBeUndefined();
        expect(events()).toHaveLength(0);
        await vi.waitFor(() =>
          expect(events()).toMatchObject([{ status: 404, auth_state: "unknown" }]),
        );
        expect(signal?.aborted).toBe(true);
      } finally {
        blocked.resolve(fixture.result());
      }
    },
  );
});

it("limits verification to Test and an exact same-origin critical API gateway error", async () => {
  const fixture = syntheticSession();
  const headers = {
    ...fixture.headers,
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    accept: "application/json",
  };
  const options = { registry: { products: [] }, testSessionObservation: fixture.adapter };
  await observed({ ...options, deployment: "test" }, async (base, events) => {
    await request(base + "/auth/me", { ...headers, "sec-fetch-site": "same-site" });
    await request(base + "/auth/unknown", headers);
    await request(base + "/auth/me", headers);
    await vi.waitFor(() =>
      expect(events()).toMatchObject([
        { status: 404, auth_state: "unknown" },
        { status: 404, auth_state: "unknown" },
        { status: 404, auth_state: "authenticated" },
      ]),
    );
    expect(fixture.adapter.verify).toHaveBeenCalledTimes(1);
  });
  await observed({ ...options, deployment: "production" }, async (base, events) => {
    await request(base + "/auth/me", headers);
    await vi.waitFor(() =>
      expect(events()).toMatchObject([{ status: 404, auth_state: "unknown" }]),
    );
    expect(fixture.adapter.verify).toHaveBeenCalledTimes(1);
  });
});

it("flushes an outstanding identity observation as unknown once when shutting down", async () => {
  const fixture = syntheticSession();
  const blocked = Promise.withResolvers<VerifiedSession>();
  await observed(
    {
      deployment: "test",
      testSessionObservation: { ...fixture.adapter, verify: () => blocked.promise },
    },
    async (base, events) => {
      try {
        await request(base + "/motion/editor", fixture.headers);
        finishPendingRequests();
        expect(events()).toMatchObject([{ status: 404, auth_state: "unknown" }]);
      } finally {
        blocked.resolve(fixture.result());
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      finishPendingRequests();
      expect(events()).toHaveLength(1);
    },
  );
});

it("does not introspect an upstream error", async () => {
  const fixture = syntheticSession();
  await observed(
    {
      deployment: "test",
      testSessionObservation: fixture.adapter,
      fetch: async () => new Response("synthetic upstream", { status: 404 }),
    },
    async (base, events) => {
      await request(base + "/auth/me", {
        ...fixture.headers,
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
        accept: "application/json",
      });
      await vi.waitFor(() =>
        expect(events()).toMatchObject([
          { status: 404, error_origin: "upstream", auth_state: "unknown" },
        ]),
      );
      expect(fixture.adapter.verify).not.toHaveBeenCalled();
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

it("wires A and B into restricted completions without leaking synthetic credentials", async () => {
  let current: Grant | null = null;
  const grants: GrantStore = {
    create: async (grant) => {
      if (current) return false;
      current = grant;
      return true;
    },
    read: async (hash, version) =>
      current?.grantHash === hash && current.grantKeyVersion === version ? current : null,
    update: async (expected, grant) => {
      if (current?.generation !== expected || current.grantHash !== grant.grantHash) return false;
      current = grant;
      return true;
    },
    revoke: async () => {
      current = null;
      return true;
    },
  };
  const origin = "https://apps-test.powerformer.net";
  const gate = randomBytes(32).toString("hex");
  const keys = createSyntheticVisitorKeys("test", { origin, gate });
  const controller = createSyntheticSessionController({
    deployment: "test",
    origin,
    enabled: true,
    readGrant: grants.read,
    revoke: async () => "revoked",
  });
  if (!keys || !controller) throw new Error("synthetic fixture unavailable");
  const sink = {
    record: vi.fn<ReturnType<typeof createTrafficDrillStore>["record"]>(async (record) =>
      record.identity ? "accepted" : "unknown",
    ),
  };
  const metrics = new GatewayMetrics();
  const cookies = new Map<string, string>();
  const headers = {
    host: new URL(origin).host,
    origin,
    "sec-fetch-site": "same-origin",
    "x-od-synthetic-consent": gate,
  };
  const navigation = {
    ...headers,
    "user-agent": "Mozilla/5.0 Chrome/121.0 Safari/537.36",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    accept: "text/html",
    "x-od-drill-fault": "404",
  };
  const cookie = () => [...cookies.values()].join("; ");
  try {
    await observed(
      {
        deployment: "test",
        shellDir: "/synthetic-fixture-no-files",
        visitorConsent: { origin, gate, shared: { store: grants, ...keys } },
        trafficDrillController: controller,
        fetch: async () => new Response("fixture upstream", { status: 404 }),
      },
      async (base, events) => {
        const post = async (path: string, action: IncomingHttpHeaders) => {
          const result = await request(
            base + path,
            { ...headers, ...action, cookie: cookie() },
            "POST",
          );
          for (const line of result["set-cookie"] ?? []) {
            const pair = line.split(";", 1)[0] ?? "";
            cookies.set(pair.split("=", 1)[0] ?? "", pair);
          }
        };
        await request(base + "/auth/me", { host: headers.host });
        await request(base + "/motion/editor", navigation);
        await vi.waitFor(() => expect(sink.record).toHaveBeenCalledTimes(1));
        expect(sink.record.mock.calls[0]?.[0]).toMatchObject({
          completion: { status: 404, routeMatched: true, authState: "unknown" },
          identity: null,
        });
        await post(VISITOR_CONSENT_PATH, { "x-od-consent-action": "accept" });
        await post(SYNTHETIC_SESSION_CONTROL_PATH, {
          "x-od-drill-action": "issue",
          "x-od-drill-account": "synthetic-a",
        });
        await post(VISITOR_CONSENT_PATH, { "x-od-consent-action": "link" });
        await post(SYNTHETIC_SESSION_CONTROL_PATH, {
          "x-od-drill-action": "bind",
          "x-od-drill-consent": "explicit",
        });
        await request(base + "/motion/editor", { ...navigation, cookie: cookie() });
        await vi.waitFor(() => expect(sink.record).toHaveBeenCalledTimes(2));
        await request(base + "/auth/me", {
          ...navigation,
          cookie: cookie(),
          "sec-fetch-mode": "cors",
          "sec-fetch-dest": "empty",
          accept: "application/json",
        });
        await vi.waitFor(() => expect(sink.record).toHaveBeenCalledTimes(3));
        const document = sink.record.mock.calls[1]?.[0];
        const api = sink.record.mock.calls[2]?.[0];
        expect(document).toMatchObject({
          completion: { status: 404, routeId: "shell.document", authState: "authenticated" },
          identity: { accountGeneration: 1 },
        });
        expect(api).toMatchObject({
          completion: {
            status: 404,
            routeId: "proxy.auth",
            errorOrigin: "gateway",
            routeMatched: true,
          },
        });
        expect(Boolean(document?.identity?.accountHash)).toBe(true);
        expect(api?.identity?.accountHash === document?.identity?.accountHash).toBe(true);
        await request(base + "/auth/me", {
          ...navigation,
          cookie: cookie(),
          "sec-fetch-mode": "cors",
          "sec-fetch-dest": "empty",
          authorization: "Bearer synthetic-fixture-only",
        });
        await vi.waitFor(() => expect(sink.record).toHaveBeenCalledTimes(4));
        expect(sink.record.mock.calls[3]?.[0]).toMatchObject({ identity: null });
        const normal = JSON.stringify(events()) + metrics.render();
        expect(normal.includes(gate)).toBe(false);
        for (const pair of cookies.values())
          expect(normal.includes(pair.split("=")[1] ?? "")).toBe(false);
        for (const [record] of sink.record.mock.calls) {
          expect(
            [
              record.identity?.visitorHash,
              record.identity?.accountHash,
              record.identity?.sessionHash,
            ].every((value) => !value || !normal.includes(value)),
          ).toBe(true);
        }
        expect(metrics.render()).toContain(
          'od_traffic_drill_records_total{service="od-gateway",result="accepted"} 2',
        );
        expect(metrics.render()).toContain(
          'od_traffic_drill_records_total{service="od-gateway",result="unknown"} 2',
        );
      },
      sink,
      metrics,
    );
  } finally {
    controller.close();
  }
  let sanitized: Headers | undefined;
  await observed(
    {
      deployment: "test",
      fetch: async (incoming) => {
        sanitized = incoming.headers;
        return new Response("fixture");
      },
    },
    async (base, events) => {
      await request(base + "/auth/me", {
        ...headers,
        "x-od-drill-fault": "404",
        cookie: cookie() + "; fixture_keep=1",
      });
      await request(base + SYNTHETIC_SESSION_CONTROL_PATH, headers, "POST");
      await vi.waitFor(() => expect(events()).toHaveLength(2));
      expect(sanitized?.has("x-od-drill-fault")).toBe(false);
      expect(sanitized?.has("x-od-synthetic-consent")).toBe(false);
      expect(sanitized?.get("cookie") === "fixture_keep=1").toBe(true);
      expect(events()[1]?.status).toBe(404);
    },
  );
});

const lane = {
  mountBase: "/motion",
  servicePrefix: "/motion/_svc",
  shellAssetPrefix: "/motion/_shell",
  exitOrigin: "https://lane.example",
  gameService: "http://game.internal",
};
const laneHeaders = {
  host: "lane.example",
  origin: lane.exitOrigin,
  cookie: "om_session=FAKE_FIRST; omm_session=FAKE_SECOND",
  "x-od-request-id": "FAKE_UNTRUSTED",
};
const laneIdentity = (account: string) =>
  Response.json({
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: account, appUserId: account },
    activeWorkspaceId: "local",
    workspaces: [{ id: "local", externalWorkspaceId: "team" }],
  });

it("keeps template media destinations and query values out of request logs", async () => {
  const storage = "https://media.example";
  await observed(
    {
      mount: { ...lane, motionMediaOrigins: [storage] },
      deployment: "test",
      fetch: async (req) =>
        req.url.endsWith("/auth/me")
          ? laneIdentity("paired")
          : Response.redirect(storage + "/FAKE_OBJECT?opaque=FAKE_VALUE"),
    },
    async (base, events) => {
      for (const headers of [{ host: laneHeaders.host }, laneHeaders]) {
        const response = await request(base + "/motion/_svc/api/templates/demo/poster", headers);
        expect(!!response.location).toBe(true);
      }
      await vi.waitFor(() => expect(events()).toHaveLength(2));
      expect(events().map((event) => event.status)).toEqual([302, 302]);
      expect(/media\.example|FAKE_|opaque/iu.test(JSON.stringify(events()))).toBe(false);
    },
  );
});

it("correlates a mounted repair through both checks and a retried logout", async () => {
  const calls: Headers[] = [];
  const ray = "0123456789abcdef-LAX";
  const ingress = "0123456789abcdef".repeat(2);
  await observed(
    {
      mount: lane,
      deployment: "test",
      fetch: async (req) => {
        calls.push(req.headers);
        if (req.url.endsWith("/auth/logout"))
          return calls.length === 3
            ? new Response(null, { status: 503 })
            : Response.json({ ok: true });
        return laneIdentity(new URL(req.url).hostname);
      },
    },
    async (base, events) => {
      const result = await request(
        base + "/motion/_svc/auth/logout",
        { ...laneHeaders, "cf-ray": ray, "x-request-id": ingress },
        "POST",
      );
      await vi.waitFor(() => expect(events()).toHaveLength(1));
      const id = result["x-od-request-id"];
      expect(id).toMatch(/^[a-f0-9-]{36}$/u);
      expect(calls).toHaveLength(4);
      for (const h of calls) {
        expect(h.get("x-od-request-id")).toBe(id);
        expect(h.get("x-request-id")).toBe(id);
        expect(h.get("cf-ray")).toBe(ray);
      }
      expect(events()[0]).toMatchObject({
        request_id: id,
        cf_ray: ray,
        ingress_request_id_hint: ingress,
        route_id: "mount.repair",
        route_template: "/motion/_svc/auth/logout",
        route_group: "auth",
        mount_gate_ms: expect.any(Number),
        mount_stages: ["game_me", "motion_me", "motion_logout", "motion_logout"].map(
          (stage, i) => ({ stage, status: i === 2 ? 503 : 200, duration_ms: expect.any(Number) }),
        ),
      });
      expect(JSON.stringify(events())).not.toContain("FAKE_");
    },
  );
});

it("rejects malformed correlation values and logs only the fixed mounted callback template", async () => {
  const calls: Headers[] = [];
  await observed(
    {
      mount: lane,
      deployment: "test",
      fetch: async (req) => {
        calls.push(req.headers);
        return new Response(null, { status: 302 });
      },
    },
    async (base, events) => {
      const result = await request(base + "/motion/_svc/auth/callback?code=FAKE_PRIVATE", {
        ...laneHeaders,
        "cf-ray": "0123456789abcdef-LAX, FAKE_VALUE",
        "x-request-id": "FAKE_VALUE",
      });
      await vi.waitFor(() => expect(events()).toHaveLength(1));
      const id = result["x-od-request-id"];
      expect(calls[0]?.get("x-od-request-id")).toBe(id);
      expect(calls[0]?.get("x-request-id")).toBe(id);
      expect(calls[0]?.has("cf-ray")).toBe(false);
      expect(events()[0]).toMatchObject({
        request_id: id,
        cf_ray: null,
        ingress_request_id_hint: null,
        route_id: "mount.callback",
        route_template: "/motion/_svc/auth/callback",
        route_matched: true,
        route_group: "auth",
        mount_stages: [{ stage: "motion_forward", status: 302, duration_ms: expect.any(Number) }],
      });
      expect(JSON.stringify(events())).not.toContain("FAKE_");
    },
  );
});

it("records failed probes without logging upstream errors or losing the response classification", async () => {
  await observed(
    {
      mount: lane,
      deployment: "test",
      fetch: async () => {
        throw new Error("FAKE_DOWNSTREAM");
      },
    },
    async (base, events) => {
      await request(base + "/motion/_shell/session", laneHeaders);
      await vi.waitFor(() => expect(events()).toHaveLength(1));
      expect(events()[0]).toMatchObject({
        route_id: "mount.session",
        status: 503,
        mount_stages: [{ stage: "game_me", duration_ms: expect.any(Number), status: null }],
      });
      expect(JSON.stringify(events())).not.toContain("FAKE_");
    },
  );
});

it.each([
  ["account/summary", "mount.summary", "GET", "FAKE_CLIENT_ID"],
  ["preview/open", "mount.open", "POST", "12345678-1234-1234-1234-123456789abc"],
])(
  "uses gateway IDs for mounted %s probes and forwarding",
  async (path, route, method, incoming) => {
    const metrics = new GatewayMetrics();
    const calls: Headers[] = [];
    await observed(
      {
        mount: lane,
        deployment: "test",
        fetch: async (req) => {
          calls.push(req.headers);
          return req.url.endsWith("/auth/me") ? laneIdentity("owner") : Response.json({});
        },
      },
      async (base, events) => {
        const result = await request(
          base + "/motion/_svc/motion-api/" + path,
          { ...laneHeaders, "x-request-id": incoming },
          method,
        );
        await vi.waitFor(() => expect(events()).toHaveLength(1));
        const id = result["x-od-request-id"];
        expect(id).toMatch(/^[a-f0-9-]{36}$/u);
        expect(id).not.toBe(incoming);
        expect(calls).toHaveLength(3);
        for (const h of calls) {
          expect(h.get("x-request-id")).toBe(id);
          expect(h.get("x-od-request-id")).toBe(id);
        }
        expect(events()[0]).toMatchObject({
          request_id: id,
          route_id: route,
          product: "motion",
          route_group: "api",
          mount_stages: ["game_me", "motion_me", "motion_forward"].map((stage) => ({
            stage,
            status: 200,
          })),
        });
        expect(JSON.stringify(events())).not.toContain("FAKE_");
        expect(metrics.render()).toContain(`product="motion",route_id="${route}"`);
      },
      undefined,
      metrics,
    );
  },
);

it.each(["", "~t/private-token.private-signature/"])(
  "omits mounted Game play paths and queries from completion events (%s)",
  async (prefix) => {
    await observed(
      {
        ...laneOptions,
        fetch: async () => new Response("cover", { headers: { "content-type": "image/png" } }),
      },
      async (base, events) => {
        await request(
          base + "/api/game/games/g/play/" + prefix + "private-object.png?title=private-query",
          {
            host: new URL(ogsdOrigin).host,
          },
        );
        await vi.waitFor(() => expect(events()).toMatchObject([{ status: 200 }]));
        expect(JSON.stringify(events())).not.toContain("private-");
      },
    );
  },
);

it("omits export identifiers and signed storage locations from mounted Game events", async () => {
  const location =
    laneGame.storage + laneGame.bucket + "private-object.mp4?X-Amz-Signature=private-signature";
  await observed(
    {
      ...laneOptions,
      fetch: async (req) =>
        req.url.endsWith("/auth/me") ? laneIdentity("owner") : Response.redirect(location, 302),
    },
    async (base, events) => {
      const response = await request(base + "/api/game/exports/private-job/view?frame=1", {
        host: new URL(ogsdOrigin).host,
        cookie: "om_session=private-session",
      });
      expect(response.location).toBe(location);
      await vi.waitFor(() => expect(events()).toMatchObject([{ status: 302 }]));
      const logged = JSON.stringify(events());
      expect(logged).not.toMatch(/private-|X-Amz-Signature|frame=1/u);
      expect(logged).not.toContain(laneGame.storage);
    },
  );
});
