import type { ProductRegistry } from "@open-design/contracts";
import { describe, expect, it } from "vitest";
import { createGateway } from "./app.ts";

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
      products: [{ name: "motion" }],
      productFeatures: { motion: { diskless: true, localAgents: false } },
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
    } as unknown as ProductRegistry;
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
});
