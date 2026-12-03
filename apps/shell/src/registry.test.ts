import { describe, expect, it } from "vitest";
import { EMPTY_REGISTRY, loadRegistry } from "./registry.ts";

const respond = (body: unknown, status = 200): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe("loadRegistry", () => {
  it("returns the gateway's enabled products", async () => {
    const registry = await loadRegistry(respond({ products: [{ name: "motion" }] }));
    expect(registry).toEqual({ products: [{ name: "motion" }] });
  });

  it("falls back to an empty registry when the gateway fails", async () => {
    expect(await loadRegistry(respond({}, 502))).toEqual(EMPTY_REGISTRY);
    expect(
      await loadRegistry((async () => {
        throw new Error("offline");
      }) as typeof fetch),
    ).toEqual(EMPTY_REGISTRY);
  });

  it("falls back to an empty registry when the payload has the wrong shape", async () => {
    expect(await loadRegistry(respond({ products: [{ title: "motion" }] }))).toEqual(
      EMPTY_REGISTRY,
    );
  });
});
