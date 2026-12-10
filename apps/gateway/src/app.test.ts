import { once } from "node:events";
import { createServer, get, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "./app.ts";
import migration from "../../../registry/migration.json" with { type: "json" };
import { parseRegistry, type GatewayRegistry } from "./registry.ts";

const registry = {
  products: [{ name: "motion", serviceUrl: "http://motion.internal:3000" }, { name: "game" }],
};

const documentRequest = { headers: { Accept: "text/html", "Sec-Fetch-Dest": "document" } };

describe("gateway", () => {
  it("reports health", async () => {
    const res = await createGateway({ registry }).request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("shows a reloadable 503 page when a browser opens a bookmark during drain", async () => {
    const releaseId = `sha256:${"a".repeat(64)}`;
    const gateway = createGateway({
      registry,
      shellDir: "unused",
      isDraining: () => true,
      releaseId,
    });
    const res = await gateway.request("/motion/editor/project?source=bookmark", documentRequest);
    expect(res.status).toBe(503);
    expect(res.headers.get("Connection")).toBe("close");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("x-od-release")).toBe(releaseId);
    const html = await res.text();
    expect(html).toContain("Reload this page");
    expect(html).toContain(`<meta name="od-release" content="${releaseId}">`);

    const api = await gateway.request("/api/motion/runtime-config", documentRequest);
    expect(api.status).toBe(503);
    expect(api.headers.get("Cache-Control")).toBe("no-store");
    expect(api.headers.get("x-od-release")).toBe(releaseId);
    expect(await api.json()).toEqual({ error: "gateway_draining" });

    const asset = await gateway.request("/assets/app-12345678.js", {
      headers: { Accept: "*/*", "Sec-Fetch-Dest": "script" },
    });
    expect(asset.status).toBe(503);
    expect(asset.headers.get("Cache-Control")).toBe("no-store");
    expect(await asset.json()).toEqual({ error: "gateway_draining" });
  });

  it("publishes only enabled products, without service URLs", async () => {
    const res = await createGateway({ registry }).request("/__od/registry");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ products: [{ name: "motion" }] });
  });

  it.each([undefined, `sha256:${"a".repeat(64)}`])(
    "reserves the gateway release header when configured with %s",
    async (releaseId) => {
      const upstreamRelease = `sha256:${"b".repeat(64)}`;
      const gateway = createGateway({
        registry,
        ...(releaseId && { releaseId }),
        fetch: async () =>
          Response.json(
            { ok: true },
            {
              headers: { "x-od-release": upstreamRelease, "x-od-motion-release": upstreamRelease },
            },
          ),
      });
      const response = await gateway.request("/api/motion/projects");
      expect(response.headers.get("x-od-release")).toBe(releaseId ?? null);
      expect(response.headers.get("x-od-motion-release")).toBe(upstreamRelease);
      expect(await response.json()).toEqual({ ok: true });
    },
  );

  it("does not cache unexpected gateway failures", async () => {
    const error = new Error("campaign clock failed");
    const log = vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const gateway = createGateway({
      registry,
      campaignClock: () => {
        throw error;
      },
    });
    const response = await gateway.request("/__od/campaigns");
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(log).toHaveBeenCalledWith(error);
    log.mockRestore();
  });

  it("publishes each enabled product's features, and home and links", async () => {
    const configured = {
      products: [
        {
          name: "motion",
          serviceUrl: "http://motion.internal:3000",
          features: { diskless: true, localAgents: false },
        },
        { name: "game", features: { arcade: true } },
      ],
      home: "/motion/explore",
      links: { mcpSetup: "/motion/mcp-setup" },
    };
    const res = await createGateway({ registry: configured }).request("/__od/registry");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      products: [{ name: "motion", features: { diskless: true, localAgents: false } }],
      home: "/motion/explore",
      links: { mcpSetup: "/motion/mcp-setup" },
    });
    expect(text).not.toContain("motion.internal");
  });

  it("publishes validated service prefixes and browser telemetry separately from links", async () => {
    const configured = {
      ...registry,
      links: { mcpSetup: "/motion/mcp-setup" },
      services: { product: "/motion-api", auth: "/auth" },
      telemetry: {
        sentry: {
          dsn: "https://example@telemetry.invalid/123",
          environment: "test",
          release: "shell-test",
          tracesSampleRate: 0.25,
          ignored: "private",
        },
      },
    };
    const res = await createGateway({ registry: configured }).request("/__od/registry");
    expect(await res.json()).toEqual({
      products: [{ name: "motion" }],
      links: { mcpSetup: "/motion/mcp-setup" },
      services: { product: "/motion-api", auth: "/auth" },
      telemetry: {
        sentry: {
          dsn: "https://example@telemetry.invalid/123",
          environment: "test",
          release: "shell-test",
          tracesSampleRate: 0.25,
        },
      },
    });
  });

  it("cannot be talked into publishing a service URL", async () => {
    // Every place a request could reach: query, path variants, headers, methods.
    const secret = "http://motion.internal:3000";
    const leaky = {
      products: [{ name: "motion", serviceUrl: secret, features: { serviceUrl: secret } }],
      serviceUrl: secret,
      links: { service: secret },
    } as unknown as GatewayRegistry;
    const gateway = createGateway({ registry: leaky });
    for (const [path, init] of [
      ["/__od/registry", {}],
      ["/__od/registry?full=1&include=serviceUrl", {}],
      ["/__od/registry/", {}],
      ["/__od/registry", { headers: { accept: "application/json", "x-od-debug": "1" } }],
      ["/__od/registry", { method: "POST", body: "{}" }],
      ["/__od//registry", {}],
    ] as const) {
      const res = await gateway.request(path, init);
      expect(`${path}: ${await res.text()}`).not.toContain("motion.internal");
    }
  });

  it("returns 404 for a product without a service URL", async () => {
    const res = await createGateway({ registry }).request("/api/game/levels");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "product_disabled", product: "game" });
  });

  it("forwards an enabled product's API call with path, query, method and body unchanged", async () => {
    const seen: { url: string; method: string; body: string }[] = [];
    const gateway = createGateway({
      registry,
      fetch: async (request) => {
        seen.push({ url: request.url, method: request.method, body: await request.text() });
        return new Response("ok", { status: 201 });
      },
    });

    const res = await gateway.request("http://od.local/api/motion/projects?limit=5", {
      method: "POST",
      body: '{"title":"demo"}',
      headers: { "content-type": "application/json" },
    });

    expect(res.status).toBe(201);
    expect(seen).toEqual([
      {
        url: "http://motion.internal:3000/api/motion/projects?limit=5",
        method: "POST",
        body: '{"title":"demo"}',
      },
    ]);
  });

  it("forwards to a service URL with a path, keeping the path as a prefix", async () => {
    for (const serviceUrl of [
      "http://motion.internal:3000/base",
      "http://motion.internal:3000/base/",
    ]) {
      const seen: string[] = [];
      const gateway = createGateway({
        registry: { products: [{ name: "motion", serviceUrl }] },
        fetch: async (request) => {
          seen.push(request.url);
          return new Response("ok");
        },
      });
      await gateway.request("http://od.local/api/motion/projects/p%2F1?limit=5");
      expect(seen).toEqual(["http://motion.internal:3000/base/api/motion/projects/p%2F1?limit=5"]);
    }
  });
});

describe("gateway: forwarding headers", () => {
  it("passes credentials and makes upstream cookies host-only with public paths", async () => {
    const gateway = createGateway({
      registry: {
        products: [{ name: "motion", serviceUrl: "http://motion.internal:3000/base/" }],
        sharedSessionCookies: { motion: "om_session" },
      },
      fetch: async (request) => {
        expect(request.headers.get("cookie")).toBe("session=fixture; preference=dark");
        expect(request.headers.get("authorization")).toBe("Bearer fixture");
        return new Response(null, {
          headers: [
            [
              "Set-Cookie",
              "om_session=fixture; dOmAiN=motion.internal; Path=/base; HttpOnly; Secure",
            ],
            ["Set-Cookie", "state=fixture; Path=/base/auth; SameSite=Lax"],
            ["Set-Cookie", "cleared=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/auth/desktop"],
            ["Set-Cookie", "outside=fixture; Path=/baseball"],
            ["Set-Cookie", "scoped=fixture; HttpOnly"],
          ],
        });
      },
    });

    const res = await gateway.request("https://od.local/auth/callback", {
      headers: { cookie: "session=fixture; preference=dark", authorization: "Bearer fixture" },
    });

    expect(res.headers.getSetCookie()).toEqual([
      "om_session=fixture; Path=/; HttpOnly; Secure",
      "state=fixture; Path=/auth; SameSite=Lax",
      "cleared=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/auth/desktop",
      "outside=fixture; Path=/auth",
      "scoped=fixture; HttpOnly",
    ]);
  });

  it("confines product cookies to their API path for explicit, missing and invalid paths", async () => {
    const gateway = createGateway({
      registry: { products: [{ name: "other", serviceUrl: "http://other.internal/base" }] },
      fetch: async () =>
        new Response(null, {
          headers: [
            ["Set-Cookie", "om_session=fixture; Domain=od.local; Path=/"],
            ["Set-Cookie", "missing=fixture; HttpOnly"],
            ["Set-Cookie", "invalid=fixture; Path=relative"],
            ["Set-Cookie", "other=fixture; Path=/api/other-product"],
            ["Set-Cookie", "narrow=fixture; Path=/base/api/other/settings"],
          ],
        }),
    });
    const res = await gateway.request("https://od.local/api/other");
    expect(res.headers.getSetCookie()).toEqual([
      "om_session=fixture; Path=/api/other",
      "missing=fixture; HttpOnly; Path=/api/other",
      "invalid=fixture; Path=/api/other",
      "other=fixture; Path=/api/other",
      "narrow=fixture; Path=/api/other/settings",
    ]);
  });

  it("allows any configured product to share its session cookie at the root path", async () => {
    const gateway = createGateway({
      registry: parseRegistry(
        JSON.stringify({
          products: [{ name: "other", serviceUrl: "http://other.internal" }],
          sharedSessionCookies: { other: "other_session" },
        }),
      ),
      fetch: async () =>
        new Response(null, { headers: { "set-cookie": "other_session=fixture; Path=/" } }),
    });
    const res = await gateway.request("/api/other/projects");
    expect(res.headers.getSetCookie()).toEqual(["other_session=fixture; Path=/"]);
    expect(await (await gateway.request("/__od/registry")).json()).toEqual({
      products: [{ name: "other" }],
    });
  });

  it("confines the session cookie when the registry has no sharing configuration", async () => {
    const gateway = createGateway({
      registry,
      fetch: async () =>
        new Response(null, { headers: { "set-cookie": "om_session=fixture; Path=/" } }),
    });
    const res = await gateway.request("/auth/callback");
    expect(res.headers.getSetCookie()).toEqual(["om_session=fixture; Path=/auth"]);
  });

  it("does not allow a Set-Cookie pair without an equals sign to retain a root path", async () => {
    const configured = { ...registry, sharedSessionCookies: { motion: "om_session" } };
    const gateway = createGateway({
      registry: configured,
      fetch: async () => new Response(null, { headers: { "set-cookie": "om_session; Path=/" } }),
    });
    const res = await gateway.request("/auth/callback");
    expect(res.headers.getSetCookie()).toEqual(["om_session; Path=/auth"]);
  });

  it.each([
    ["/api/other/projects", "om_session=fixture; theme=dark", "theme=dark"],
    ["/api/other/projects", "om_session=fixture", null],
    ["/api/motion/projects", "om_session=fixture; theme=dark", "om_session=fixture; theme=dark"],
    ["/motion-api/x", "om_session=fixture; theme=dark", "om_session=fixture; theme=dark"],
    [
      "/api/other/projects",
      "theme=dark; om_session=one; om_session=two; locale=en",
      "theme=dark; locale=en",
    ],
    ["/api/motion/projects", "other_session=fixture; om_session=fixture", "om_session=fixture"],
    ["/api/other/projects", "other_session=fixture; om_session=fixture", "other_session=fixture"],
  ])("forwards only the permitted shared cookies at %s (%s)", async (path, cookie, expected) => {
    const configured = {
      products: [...registry.products, { name: "other", serviceUrl: "http://other.internal" }],
      sharedSessionCookies: { motion: "om_session", other: "other_session" },
    };
    const gateway = createGateway({
      registry: configured,
      fetch: async (request) => Response.json(request.headers.get("cookie")),
    });
    const res = await gateway.request(path, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toBe(expected);
  });

  it("keeps an isolated product's session and transactions within its API boundary", async () => {
    const seen: unknown[] = [];
    const gateway = createGateway({
      registry: parseRegistry(
        JSON.stringify({
          products: [
            registry.products[0],
            { name: "game", serviceUrl: "http://game.internal/base" },
            { name: "other", serviceUrl: "http://other.internal" },
          ],
          sharedSessionCookies: { motion: "om_session" },
          isolatedSessionCookiePrefixes: { game: "game_", other: "other-" },
        }),
      ),
      fetch: async (request) => {
        const url = new URL(request.url);
        seen.push([
          url.hostname,
          url.pathname,
          request.method,
          request.headers.get("cookie"),
          request.headers.get("origin"),
        ]);
        if (url.hostname === "motion.internal") {
          return new Response(null, {
            status: 302,
            headers: [
              ["Location", "/motion/explore"],
              ["Set-Cookie", "om_session=updated; Path=/; HttpOnly"],
              ["Set-Cookie", "game_pref=light; Path=/"],
            ],
          });
        }
        if (url.hostname === "other.internal") {
          return new Response(null, {
            headers: [
              ["Set-Cookie", "other-pref=dark; Path=/"],
              ["Set-Cookie", "game_pref=light; Path=/"],
            ],
          });
        }
        if (url.pathname.endsWith("/summary")) return Response.json({ authenticated: false });
        if (url.pathname.endsWith("/callback")) {
          return new Response(null, {
            status: 302,
            headers: [
              ["Location", "/game/app"],
              [
                "Set-Cookie",
                "game_session=game; Domain=game.internal; Path=/base; HttpOnly; Secure; SameSite=Lax",
              ],
              ["Set-Cookie", "game_oidc_tx_fixture=; Path=/base/api/game/auth; Max-Age=0"],
              ["Set-Cookie", "theme=dark; Path=/"],
            ],
          });
        }
        return new Response(null, {
          headers: { "Set-Cookie": "game_session=; Path=/; Max-Age=0; HttpOnly; Secure" },
        });
      },
    });
    const callback = await gateway.request("/api/game/auth/callback", {
      headers: { cookie: "om_session=motion; om_oidc_tx=motion; game_oidc_tx_fixture=game" },
    });
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/game/app");
    expect(callback.headers.get("Cache-Control")).toBe("private, no-store");
    expect(callback.headers.getSetCookie()).toEqual([
      "game_session=game; Path=/api/game; HttpOnly; Secure; SameSite=Lax",
      "game_oidc_tx_fixture=; Path=/api/game/auth; Max-Age=0",
    ]);
    const logout = await gateway.request("https://od.local/api/game/auth/logout", {
      method: "POST",
      headers: { origin: "https://od.local", cookie: "om_session=motion; game_session=game" },
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.get("Cache-Control")).toBe("private, no-store");
    expect(logout.headers.getSetCookie()).toEqual([
      "game_session=; Path=/api/game; Max-Age=0; HttpOnly; Secure",
    ]);
    const summary = await gateway.request("/api/game/account/summary", {
      headers: { cookie: "om_session=motion; other-pref=dark" },
    });
    expect(await summary.json()).toEqual({ authenticated: false });
    expect(summary.headers.get("Cache-Control")).toBe("private, no-store");
    const other = await gateway.request("/api/other/preferences", {
      headers: { cookie: "game_pref=light; other-pref=dark" },
    });
    expect(other.headers.getSetCookie()).toEqual(["other-pref=dark; Path=/api/other"]);
    const motionCallback = await gateway.request("/auth/callback", {
      headers: { cookie: "om_oidc_tx=motion; om_session=motion; game_session=game" },
    });
    expect(motionCallback.status).toBe(302);
    expect(motionCallback.headers.get("location")).toBe("/motion/explore");
    expect(motionCallback.headers.getSetCookie()).toEqual(["om_session=updated; Path=/; HttpOnly"]);
    expect(await (await gateway.request("/__od/registry")).json()).toEqual({
      products: [{ name: "motion" }, { name: "game" }, { name: "other" }],
    });
    expect(seen).toEqual([
      ["game.internal", "/base/api/game/auth/callback", "GET", "game_oidc_tx_fixture=game", null],
      [
        "game.internal",
        "/base/api/game/auth/logout",
        "POST",
        "game_session=game",
        "https://od.local",
      ],
      ["game.internal", "/base/api/game/account/summary", "GET", null, null],
      ["other.internal", "/api/other/preferences", "GET", "other-pref=dark", null],
      ["motion.internal", "/auth/callback", "GET", "om_oidc_tx=motion; om_session=motion", null],
    ]);
  });

  it("escapes cookie attribute delimiters when a service is supplied directly", async () => {
    const gateway = createGateway({
      registry: {
        products: [{ name: "legacy;Domain=od.local", serviceUrl: "http://motion.example" }],
      },
      fetch: async () => new Response(null, { headers: { "set-cookie": "theme=dark; Path=/" } }),
    });
    const res = await gateway.request("https://od.local/api/legacy;Domain=od.local");
    expect(res.headers.getSetCookie()).toEqual(["theme=dark; Path=/api/legacy%3BDomain=od.local"]);
  });

  it("sets forwarding headers from the gateway request and discards client-supplied values", async () => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(async () => new Response("ok"));
    const gateway = createGateway({ registry, fetch });
    const res = await gateway.request("https://od.local:8443/api/motion/projects", {
      headers: {
        host: "od.local:8443",
        forwarded: "for=192.0.2.1;proto=http;host=other.example",
        "x-forwarded-for": "192.0.2.1",
        "x-forwarded-host": "other.example",
        "x-forwarded-port": "9999",
        "x-forwarded-proto": "http",
        "x-forwarded-prefix": "/other",
      },
    });

    expect(res.status).toBe(200);
    const [request] = fetch.mock.calls[0]!;
    expect(request.headers.get("host")).toBeNull();
    expect(request.headers.get("forwarded")).toBeNull();
    expect(request.headers.get("x-forwarded-for")).toBeNull();
    expect(request.headers.get("x-forwarded-host")).toBe("od.local:8443");
    expect(request.headers.get("x-forwarded-port")).toBe("8443");
    expect(request.headers.get("x-forwarded-proto")).toBe("https");
    expect(request.headers.get("x-forwarded-prefix")).toBeNull();
  });

  it("overwrites the forwarded client address with the loopback socket peer", async () => {
    const gateway = createGateway({
      registry,
      fetch: async (request) => Response.json(request.headers.get("x-forwarded-for")),
    });
    const server = serve({ fetch: gateway.fetch, hostname: "127.0.0.1", port: 0 });
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const request = get(`http://127.0.0.1:${port}/api/motion/projects`, {
        headers: { "x-forwarded-for": "192.0.2.1" },
      });
      const [res] = (await once(request, "response")) as [IncomingMessage];
      expect(res.statusCode).toBe(200);
      expect(await json(res)).toBe("127.0.0.1");
    } finally {
      await closeServer(server);
    }
  });

  it("sends the public Host to the MCP service over HTTP", async () => {
    const upstream = createServer((request, response) => {
      response.end(JSON.stringify([request.headers.host, request.headers["x-forwarded-host"]]));
    });
    upstream.listen(0, "127.0.0.1");
    try {
      await once(upstream, "listening");
      const { port } = upstream.address() as AddressInfo;
      const gateway = createGateway({
        registry: { products: [{ name: "motion", serviceUrl: `http://127.0.0.1:${port}` }] },
      });
      const server = serve({ fetch: gateway.fetch, hostname: "127.0.0.1", port: 0 });
      try {
        await once(server, "listening");
        const { port: gatewayPort } = server.address() as AddressInfo;
        const request = get(`http://127.0.0.1:${gatewayPort}/mcp`, {
          headers: { host: "shell.example:8443", "x-forwarded-host": "untrusted.example" },
        });
        const [response] = (await once(request, "response")) as [IncomingMessage];
        expect(response.statusCode).toBe(200);
        expect(await json(response)).toEqual(["shell.example:8443", "shell.example:8443"]);
      } finally {
        await closeServer(server);
      }
    } finally {
      await closeServer(upstream);
    }
  });
});

describe("gateway: upstream failures and cancellation", () => {
  afterEach(() => vi.useRealTimers());

  it.each([502, 504])(
    "shows a reloadable %s page when a legacy Game bookmark cannot reach upstream",
    async (status) => {
      vi.useFakeTimers();
      const releaseId = `sha256:${"a".repeat(64)}`;
      const gateway = createGateway({
        registry,
        releaseId,
        shellDir: "unused",
        upstreamTimeoutMs: 100,
        fetch: async (request) => {
          if (status === 502) throw new TypeError("upstream unavailable");
          return new Promise((_, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason));
          });
        },
      });
      const pending = gateway.request("/game/play?source=bookmark", documentRequest);
      await vi.advanceTimersByTimeAsync(100);
      const res = await pending;
      expect(res.status).toBe(status);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.get("Content-Type")).toContain("text/html");
      expect(res.headers.get("x-od-release")).toBe(releaseId);
      const html = await res.text();
      expect(html).toContain("Reload this page");
      expect(html).toContain(`<meta name="od-release" content="${releaseId}">`);
    },
  );

  it("does not call the upstream for a request already aborted", async () => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(
      async () => new Response("unexpected upstream response"),
    );
    const gateway = createGateway({ registry, fetch });
    const res = await gateway.request("/api/motion/projects", { signal: AbortSignal.abort() });
    expect(fetch).not.toHaveBeenCalled();
    expect(res.status).toBe(502);
  });

  it("returns a structured 502 for an upstream network error", async () => {
    const gateway = createGateway({
      registry,
      fetch: async () => {
        throw new TypeError("connection to motion.internal failed");
      },
    });
    const res = await gateway.request("/api/motion/projects");
    expect(res.status).toBe(502);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "upstream_unavailable", product: "motion" });
  });

  it("aborts an upstream that stalls before headers and returns a structured 504", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const gateway = createGateway({
      registry,
      upstreamTimeoutMs: 100,
      fetch: async (request) => {
        signal = request.signal;
        return new Promise((resolve, reject) => {
          const fallback = setTimeout(() => resolve(new Response("late")), 500);
          request.signal.addEventListener("abort", () => {
            clearTimeout(fallback);
            reject(request.signal.reason);
          });
        });
      },
    });

    const pending = gateway.request("/api/motion/projects");
    await vi.advanceTimersByTimeAsync(500);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(signal?.aborted).toBe(true);
    expect(await res.json()).toEqual({ error: "upstream_timeout", product: "motion" });
  });

  it.each([
    ["/mcp", "text/event-stream"],
    ["/api/motion/events", "application/octet-stream"],
  ])(
    "streams %s as %s past the header deadline and still propagates client abort",
    async (path, contentType) => {
      vi.useFakeTimers();
      const client = new AbortController();
      let upstreamSignal: AbortSignal | undefined;
      const gateway = createGateway({
        registry,
        upstreamTimeoutMs: 100,
        fetch: async (request) => {
          upstreamSignal = request.signal;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode("data: first\n\n"));
              const later = setTimeout(
                () => controller.enqueue(encoder.encode("data: next\n\n")),
                200,
              );
              request.signal.addEventListener("abort", () => {
                clearTimeout(later);
                controller.error(request.signal.reason);
              });
            },
          });
          return new Response(body, { headers: { "content-type": contentType } });
        },
      });

      const res = await gateway.request(path, { signal: client.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toBe("data: first\n\n");
      await vi.advanceTimersByTimeAsync(200);
      expect(decoder.decode((await reader.read()).value)).toBe("data: next\n\n");
      expect(upstreamSignal?.aborted).toBe(false);
      client.abort();
      expect(upstreamSignal?.aborted).toBe(true);
      await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
    },
  );
});

describe("gateway: Motion migration paths", () => {
  it.each(["/game?cut=1", "/game/arcade/level?cut=1"])(
    "passes Motion's legacy redirect through at %s when Game is disabled",
    async (path) => {
      const location = `/studios${path}`;
      const fetch = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
        expect(new URL(request.url).pathname + new URL(request.url).search).toBe(path);
        return new Response(null, {
          status: 301,
          headers: { location, "cache-control": "public, max-age=300" },
        });
      });
      const gateway = createGateway({ registry, fetch });
      const res = await gateway.request(path, { method: "HEAD" });
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(location);
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("leaves legacy Game paths with Motion even while Game is enabled", async () => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(
      async (request) => new Response(request.url),
    );
    const paths = ["/studios/game", "/studios/game/arcade/level"];
    const motion = createGateway({ registry, fetch });
    for (const path of paths)
      expect(await (await motion.request(path)).text()).toBe(`http://motion.internal:3000${path}`);
    const composed = createGateway({
      registry: {
        products: [registry.products[0]!, { name: "game", serviceUrl: "https://game.example" }],
      },
      fetch,
    });
    for (const path of [...paths, "/game", "/game/level", "/game/application"])
      expect(await (await composed.request(path)).text()).toBe(
        `http://motion.internal:3000${path}`,
      );
    for (const path of ["/game/app", "/game/app/editor"])
      expect((await composed.request(path)).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(paths.length * 2 + 3);
  });

  it("routes only the Game auth subtree to Game while preserving Motion protocols", async () => {
    const app = createGateway({
      registry: {
        products: [registry.products[0]!, { name: "game", serviceUrl: "https://game.example" }],
        sharedSessionCookies: { motion: "om_session", game: "og_session" },
      },
      fetch: async (request) =>
        Response.json(
          { host: new URL(request.url).host, cookie: request.headers.get("cookie") },
          { headers: { "set-cookie": "preference=fixture; Path=/" } },
        ),
    });
    for (const path of ["/auth/game", "/auth/game/callback", "/api/game/projects"]) {
      const response = await app.request(path, {
        headers: { cookie: "om_session=fixture; og_session=fixture" },
      });
      expect(await response.json()).toEqual({ host: "game.example", cookie: "og_session=fixture" });
      expect(response.headers.getSetCookie()).toEqual([
        `preference=fixture; Path=${path.startsWith("/auth") ? "/auth/game" : "/api/game"}`,
      ]);
    }
    for (const path of [
      "/auth/me",
      "/auth/games",
      "/mcp",
      "/oauth/authorize",
      "/.well-known/openid-configuration",
      "/api/games/old-id",
    ]) {
      const response = await app.request(path, {
        headers: { cookie: "om_session=fixture; og_session=fixture" },
      });
      expect(await response.json()).toEqual({
        host: "motion.internal:3000",
        cookie: "om_session=fixture",
      });
    }
  });

  it("combines the Game auth path scope with an opted-in cookie namespace", async () => {
    const app = createGateway({
      registry: {
        products: [
          registry.products[0]!,
          { name: "game", serviceUrl: "https://game.example/base" },
        ],
        sharedSessionCookies: { motion: "om_session" },
        isolatedSessionCookiePrefixes: { game: "game_" },
      },
      fetch: async (request) =>
        Response.json(request.headers.get("cookie"), {
          headers: [
            ["Set-Cookie", "game_session=fixture; Domain=game.example; Path=/base; HttpOnly"],
            ["Set-Cookie", "om_oidc_tx=fixture; Path=/auth"],
          ],
        }),
    });
    const headers = { cookie: "om_session=fixture; om_oidc_tx=fixture; game_session=fixture" };
    for (const [path, scope] of [
      ["/auth/game/callback", "/auth/game"],
      ["/api/game/auth/callback", "/api/game"],
    ] as const) {
      const response = await app.request(path, { headers });
      expect(await response.json()).toBe("game_session=fixture");
      expect(response.headers.getSetCookie()).toEqual([
        `game_session=fixture; Path=${scope}; HttpOnly`,
      ]);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    const motion = await app.request("/auth/callback", { headers });
    expect(await motion.json()).toBe("om_session=fixture; om_oidc_tx=fixture");
    expect(motion.headers.getSetCookie()).toEqual(["om_oidc_tx=fixture; Path=/auth"]);
  });

  it("preserves the public Host on MCP transport only", async () => {
    const gateway = createGateway({
      registry,
      fetch: async (request) =>
        Response.json([request.headers.get("host"), request.headers.get("x-forwarded-host")]),
    });
    const origin = "https://shell.example:8443";
    const headers = { "x-forwarded-host": "untrusted.example" };
    for (const [path, host] of [
      ["/mcp", "shell.example:8443"],
      ["/oauth/authorize", null],
      ["/.well-known/oauth-authorization-server", null],
    ]) {
      expect(await (await gateway.request(origin + path, { headers })).json()).toEqual([
        host,
        "shell.example:8443",
      ]);
    }
  });

  it("preserves the public MCP Host over HTTP and streams the request and response", async () => {
    const server = createServer(async (request, response) => {
      if (request.headers.host !== "shell.example:8443") {
        response.writeHead(403).end();
        return;
      }
      response.setHeader("content-type", "text/event-stream");
      const body: unknown = await json(request);
      response.end(`data: ${JSON.stringify(body)}\n\n`);
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const gateway = createGateway({
        registry: { products: [{ name: "motion", serviceUrl: `http://127.0.0.1:${port}` }] },
      });
      const body = '{"jsonrpc":"2.0","method":"initialize","id":1}';
      const response = await gateway.request("https://shell.example:8443/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      expect(await response.text()).toBe(`data: ${body}\n\n`);
    } finally {
      await closeServer(server);
    }
  });

  it("preserves the method and upstream headers on a HEAD request for a legacy asset", async () => {
    const headers = {
      "content-type": "font/woff2",
      "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
      etag: '"fixture"',
    };
    const gateway = createGateway({
      registry,
      fetch: async (request) => {
        expect(request.method).toBe("HEAD");
        return new Response(null, { headers });
      },
    });
    const response = await gateway.request("/design-system/fonts/example.woff2", {
      method: "HEAD",
    });
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject(headers);
    expect(await response.text()).toBe("");
  });

  it.each([
    ["/motion-api/projects/p%2F1?limit=5", "POST"],
    ["/api/integration", "GET"],
    ["/api/onboarding/prepare?lang=en", "GET"],
    ["/auth/callback", "GET"],
    ["/mcp", "POST"],
    ["/mcp/session", "DELETE"],
    ["/oauth/token", "POST"],
    ["/.well-known/oauth-protected-resource/mcp", "GET"],
    ["/.well-known/oauth-authorization-server", "GET"],
    ["/install.md", "GET"],
    ["/connect/config?host=mcp", "GET"],
    ["/mcp-ui/template-recommendations/index.html", "GET"],
  ])("forwards %s to Motion unchanged", async (path, method) => {
    const challenge =
      'Bearer resource_metadata="https://od.local/.well-known/oauth-protected-resource/mcp"';
    const fetch = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
      expect(request.url).toBe(`http://motion.internal:3000${path}`);
      expect(request.method).toBe(method);
      expect(request.headers.get("x-openmotion-workspace-id")).toBe("fixture-workspace");
      expect(await request.text()).toBe(method === "POST" ? "fixture-body" : "");
      return new Response(null, { status: 401, headers: { "www-authenticate": challenge } });
    });
    const gateway = createGateway({ registry, fetch });
    const res = await gateway.request(path, {
      method,
      body: method === "POST" ? "fixture-body" : null,
      headers: { "x-openmotion-workspace-id": "fixture-workspace" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(challenge);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["/api", undefined],
    ["/api/", undefined],
    ["/api//projects", undefined],
    ["/api/unregistered", "unregistered"],
    ["/api/unregistered/projects", "unregistered"],
    ["/api/projects-extra/list", "projects-extra"],
    ["/api/legacy;Domain=od.local", "legacy;Domain=od.local"],
  ])("returns 404 for %s without contacting an upstream", async (path, product) => {
    const fetch = vi.fn<() => Promise<Response>>(async () => new Response("wrong upstream"));
    const gateway = createGateway({ registry, fetch });
    const res = await gateway.request(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "product_disabled", ...(product && { product }) });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(migration.legacyApiSegments)(
    "forwards legacy API segment %s to Motion",
    async (segment) => {
      const serviceUrl = "http://motion.example";
      const fetch = vi.fn<(request: Request) => Promise<Response>>(
        async (request) => new Response(request.url),
      );
      const gateway = createGateway({
        registry: { products: [{ name: "motion", serviceUrl }] },
        fetch,
      });
      for (const path of [`/api/${segment}`, `/api/${segment}/child?limit=5`]) {
        const res = await gateway.request(path);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(`${serviceUrl}${path}`);
      }
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ...migration.prefixes.flatMap((prefix) => [prefix, `${prefix}/child`]),
    ...migration.paths,
  ])("routes the registered migration path %s without rewriting it", async (path) => {
    const serviceUrl = "http://motion.example";
    const gateway = createGateway({
      registry: { products: [{ name: migration.product, serviceUrl }] },
      fetch: async (request) => new Response(request.url),
    });
    const url = `${path}?limit=5`;
    const response = await gateway.request(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`${serviceUrl}${url}`);
  });

  it("preserves registered product precedence and limits the migration prefixes", async () => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(
      async (request) => new Response(request.url),
    );
    const gateway = createGateway({
      registry: {
        products: [...registry.products, { name: "other", serviceUrl: "http://other.internal" }],
      },
      fetch,
    });
    const routed = await gateway.request("/api/other/projects");
    expect(await routed.text()).toBe("http://other.internal/api/other/projects");
    const disabled = await gateway.request("/api/game/levels");
    expect(await disabled.json()).toEqual({ error: "product_disabled", product: "game" });
    for (const path of [
      "/oauth2/token",
      "/.well-known-other/metadata",
      "/install.md/extra",
      "/mcp-other/sse",
      "/favicon.svg/extra",
      "/__hyperframes_config/extra",
    ]) {
      expect((await gateway.request(path)).status).toBe(404);
    }
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("disables migration paths when Motion has no service URL", async () => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(
      async () => new Response("wrong upstream"),
    );
    const gateway = createGateway({
      registry: { products: [{ name: "other", serviceUrl: "http://other.internal" }] },
      fetch,
    });
    const res = await gateway.request("/mcp");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "product_disabled", product: "motion" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("gateway: redirects from a product service", () => {
  it.each([
    ["/base/api/motion/new?next=%2F#part", "/api/motion/new?next=%2F#part"],
    ["http://motion.internal:3000/base/api/motion/new", "/api/motion/new"],
    ["//motion.internal:3000/base/api/motion/new", "/api/motion/new"],
    ["../new?ok=1#part", "/api/motion/new?ok=1#part"],
    ["/base?ok=1", "/?ok=1"],
    ["/base/api/motion/new?#", "/api/motion/new?#"],
    ["/base//external.example/", "https://od.local//external.example/"],
    ["/baseball/api/motion/new", "/baseball/api/motion/new"],
    ["https://identity.example/base/sign-in", "https://identity.example/base/sign-in"],
  ])("maps Location %s through a service URL prefix", async (location, expected) => {
    const gateway = createGateway({
      registry: { products: [{ name: "motion", serviceUrl: "http://motion.internal:3000/base/" }] },
      fetch: async () => new Response(null, { status: 302, headers: { location } }),
    });
    const res = await gateway.request("https://od.local/api/motion/old/current");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(expected);
  });

  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => closeServer(server)));
  });

  /** A real service on a free port: `/api/motion/old` answers 302 to `/api/motion/new`. */
  async function redirectingService(): Promise<string> {
    const server = createServer((request, response) => {
      if (request.url === "/api/motion/old") {
        response.writeHead(302, { location: "/api/motion/new", "set-cookie": "seen=1; Path=/" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("followed by the gateway");
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("passes a 3xx through to the browser instead of following it", async () => {
    const serviceUrl = await redirectingService();
    const gateway = createGateway({ registry: { products: [{ name: "motion", serviceUrl }] } });

    const res = await gateway.request("http://od.local/api/motion/old");

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/api/motion/new");
    expect(res.headers.get("set-cookie")).toBe("seen=1; Path=/api/motion");
    expect(await res.text()).toBe("");
  });
});

function closeServer(server: ReturnType<typeof serve>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
