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
