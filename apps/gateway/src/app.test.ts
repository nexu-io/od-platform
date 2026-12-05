import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGateway } from "./app.ts";
import type { GatewayRegistry } from "./registry.ts";

const registry = {
  products: [{ name: "motion", serviceUrl: "http://motion.internal:3000" }, { name: "game" }],
};

describe("gateway", () => {
  it("reports health", async () => {
    const res = await createGateway({ registry }).request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("publishes only enabled products, without service URLs", async () => {
    const res = await createGateway({ registry }).request("/__od/registry");
    expect(await res.json()).toEqual({ products: [{ name: "motion" }] });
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

describe("gateway: redirects from a product service", () => {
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
    expect(res.headers.get("set-cookie")).toBe("seen=1; Path=/");
    expect(await res.text()).toBe("");
  });
});

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
