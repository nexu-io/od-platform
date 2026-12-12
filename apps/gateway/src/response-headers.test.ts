import { once } from "node:events";
import { createServer, get, type IncomingMessage } from "node:http";
import { Hono } from "hono";
import { responseHeaders } from "./response-headers.ts";
import { motionReleaseBase } from "../../../registry/motion-delivery.ts";
import { IMMUTABLE_ASSET_CACHE } from "../../../registry/shell-assets.ts";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "./app.ts";
import { readResponseHeaderHosts } from "./env.ts";

const origin = "https://shell.example";
const registry = { products: [{ name: "motion", serviceUrl: "http://motion.example" }] };
const options = { registry, responseHeaderHosts: new Set(["shell.example"]) };
const hsts = "Strict-Transport-Security";
const report = "Content-Security-Policy-Report-Only";

describe("gateway response policies", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("requires opt-in for every host, including subdomains and isolated players", async () => {
    vi.stubEnv("OD_RESPONSE_HEADER_HOSTS", undefined);
    expect(readResponseHeaderHosts().size).toBe(0);
    vi.stubEnv("OD_RESPONSE_HEADER_HOSTS", " Shell.Example, other.example ");
    const hosts = readResponseHeaderHosts();
    expect([...hosts]).toEqual(["shell.example", "other.example"]);
    const off = await createGateway({ registry }).request(origin + "/healthz");
    expect(off.headers.has(hsts)).toBe(false);
    const app = createGateway({
      registry,
      responseHeaderHosts: hosts,
      fetch: async () =>
        new Response("player", {
          headers: {
            "Content-Type": "text/html",
            "Content-Security-Policy": "frame-ancestors https://shell.example",
          },
        }),
    });
    const { headers } = await app.request("https://play.shell.example/api/motion/play", {
      headers: { "X-Forwarded-Host": "shell.example" },
    });
    expect(headers.has(hsts)).toBe(false);
    expect(headers.has("X-Frame-Options")).toBe(false);
    expect(headers.has(report)).toBe(false);
    expect(headers.get("Content-Security-Policy")).toBe("frame-ancestors https://shell.example");
  });

  it.each([
    "*.example",
    "shell.example:443",
    "shell.example,",
    "https://shell.example",
    "127.0.0.1",
    "a..example",
  ])("rejects %s before startup", (value) => {
    vi.stubEnv("OD_RESPONSE_HEADER_HOSTS", value);
    expect(readResponseHeaderHosts).toThrow(/exact DNS/);
  });

  it("ignores an HTTPS absolute target and forwarded scheme on the plain edge connection", async () => {
    const server = createServer(getRequestListener(createGateway(options).fetch)).listen(
      0,
      "127.0.0.1",
    );
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing listener");
      const request = get({
        host: "127.0.0.1",
        port: address.port,
        path: origin + "/healthz",
        headers: { host: "shell.example", "X-Forwarded-Proto": "https", Forwarded: "proto=https" },
      });
      const [response] = (await once(request, "response")) as [IncomingMessage];
      response.resume();
      expect(response.statusCode).toBe(200);
      expect(response.headers["strict-transport-security"]).toBeUndefined();
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    } finally {
      server.close();
    }
  });

  it.each([200, 206, 302, 304, 401, 403, 404, 503])(
    "keeps status, challenge and redirects at %i",
    async (status) => {
      const app = createGateway({
        ...options,
        fetch: async () =>
          new Response(null, {
            status,
            headers: {
              "WWW-Authenticate": "Bearer",
              Location: "/next",
              "Content-Security-Policy": "default-src 'self'",
              "Cache-Control": "public",
              [hsts]: "max-age=30",
            },
          }),
      });
      const result = await app.request(origin + "/api/motion/data");
      expect(result.status).toBe(status);
      const { headers } = result;
      expect(headers.get("WWW-Authenticate")).toBe("Bearer");
      expect(headers.get("Location")).toContain("/next");
      expect(headers.get(hsts)).toBe("max-age=300");
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("X-Frame-Options")).toBe("DENY");
      expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(headers.get("Cache-Control")).toBe("private, no-store");
      expect(headers.get("Content-Security-Policy")).toBe("default-src 'self'");
      expect(headers.get(report)).toContain("frame-ancestors 'none'");
    },
  );

  it("makes cookie-setting responses private even on otherwise static paths", async () => {
    const app = createGateway({
      ...options,
      fetch: async () =>
        new Response(null, {
          headers: { "Set-Cookie": "theme=light", "Cache-Control": "public" },
        }),
    });
    const { headers } = await app.request(origin + "/favicon.svg");
    expect(headers.get("Cache-Control")).toBe("private, no-store");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(headers.getSetCookie()).toHaveLength(1);
  });

  it("retains a stronger transport policy and streams SSE before completion", async () => {
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const app = createGateway({
      ...options,
      fetch: async () =>
        new Response(stream.readable, {
          headers: {
            "Content-Type": "text/event-stream",
            [hsts]: "max-age=31536000; includeSubDomains",
          },
        }),
    });
    const result = await app.request(origin + "/api/motion/events");
    expect(result.headers.get(hsts)).toBe("max-age=31536000; includeSubDomains");
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    const reader = result.body!.getReader();
    const writer = stream.writable.getWriter();
    const first = new TextEncoder().encode("data: sample\n\n");
    const pending = writer.write(first);
    expect((await reader.read()).value).toEqual(first);
    await pending;
    await writer.close();
  });

  it("keeps callbacks and previews private without granting cross-origin access", async () => {
    const app = createGateway({
      ...options,
      fetch: async () => new Response(null, { status: 204 }),
    });
    for (const path of ["/auth/callback", "/__od/preview", "/api/motion/item?signed=1"]) {
      const { headers } = await app.request(origin + path, {
        method: "OPTIONS",
        headers: { Origin: "https://unknown.example" },
      });
      expect(headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(headers.get("Cache-Control")).toBe("private, no-store");
      expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
      expect(headers.get("X-Frame-Options")).toBe("DENY");
    }
  });
});

it("applies private route policies to the gateway's decoded paths and absolute DNS hosts", async () => {
  const app = createGateway({ ...options, fetch: async () => new Response("ok") });
  for (const path of ["/%61pi/motion/data", "/%61uth/callback", "/%5f_od/registry", "/%68ealthz"]) {
    const { headers, status } = await app.request(origin + "." + path);
    expect(status).toBe(200);
    expect(headers.get(hsts)).toBe("max-age=300");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Cache-Control")).toBe("private, no-store");
  }
  const auth = await app.request(origin + "/%61uth/callback");
  expect(auth.headers.get("Referrer-Policy")).toBe("no-referrer");
});

it("preserves immutable Motion and independent release files", async () => {
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use(responseHeaders(options.responseHeaderHosts));
  app.get("*", (c) =>
    c.body("module", 200, {
      "Content-Type": "text/javascript",
      "Cache-Control": IMMUTABLE_ASSET_CACHE,
    }),
  );
  for (const product of ["motion", "game"]) {
    const path = motionReleaseBase("a".repeat(64), product) + "App.js";
    const { headers } = await app.request(origin + path);
    expect(headers.get("Cache-Control")).toBe(IMMUTABLE_ASSET_CACHE);
    expect(headers.get(hsts)).toBe("max-age=300");
    expect(headers.has(report)).toBe(false);
  }
});
