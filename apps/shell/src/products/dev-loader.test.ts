import { describe, expect, it, vi } from "vitest";
import { shellOffer } from "../shell-offer.ts";
import { buildCatalog } from "./catalog.ts";
import { loadDevProducts } from "./dev-loader.ts";
import { loadProductModule } from "./load.ts";
import { packageLoader } from "./sources.ts";

const entryUrl = "/packages/alpha/src/App.ts?dev=1";
const manifest = {
  name: "alpha",
  version: "1.0.0",
  specVersion: "1",
  od: {
    kind: "product",
    capabilities: ["chrome@1"],
    app: { mount: { expose: "./App", version: "1" } },
  },
};
const productModule = { mount: () => ({ unmount() {} }) };
const alpha = { name: "alpha" };
const asResponse = (entry: unknown) => async () => Response.json({ products: [entry] });

describe("loadDevProducts", () => {
  it("loads the same-origin module through the catalog after negotiation", async () => {
    const send = vi.fn<typeof fetch>(asResponse({ manifest, entryUrl }));
    const importEntry = vi.fn<(url: string) => Promise<unknown>>(async () => productModule);
    const loader = await loadDevProducts(send, importEntry);
    expect(send).toHaveBeenCalledWith(
      "/__od/dev/products.json",
      expect.objectContaining({ credentials: "same-origin", redirect: "error" }),
    );
    const [product] = buildCatalog([alpha], [loader], shellOffer());
    expect(product!.negotiation?.outcome).toBe("load");
    expect(importEntry).not.toHaveBeenCalled();
    await expect(product!.source?.load("./Other")).rejects.toThrow(/does not expose/);
    await expect(loadProductModule(product!, new Map())).resolves.toEqual({
      status: "ready",
      module: productModule,
    });
    expect(importEntry).toHaveBeenCalledExactlyOnceWith(entryUrl);
  });

  it.each([
    "//example.test/App.ts",
    "https://example.test/App.ts",
    "http://localhost/App.ts",
    "data:text/javascript,export{}",
    "file:///App.ts",
    "/\\example.test/App.ts",
    "/\t/example.test/App.ts",
    "./App.ts",
  ])("rejects entry URL %j", async (url) => {
    const loader = await loadDevProducts(asResponse({ manifest, entryUrl: url }));
    expect(loader.sourceFor(alpha)).toBeUndefined();
  });

  it.each([
    [{ ...manifest, specVersion: 1 }, "invalid-manifest"],
    [
      { ...manifest, od: { ...manifest.od, capabilities: ["models@2"] } },
      "missing-required-capabilities",
    ],
  ])(
    "keeps refused manifests available for diagnostics without importing their entries",
    async (refused, outcome) => {
      const importEntry = vi.fn<(url: string) => Promise<unknown>>();
      const loader = await loadDevProducts(
        asResponse({ manifest: refused, entryUrl }),
        importEntry,
      );
      const [product] = buildCatalog([alpha], [loader], shellOffer());
      expect(product!.negotiation?.outcome).toBe(outcome);
      await expect(loadProductModule(product!, new Map())).resolves.toMatchObject({
        reason: "refused",
      });
      expect(importEntry).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "network failure",
      async () => {
        throw new Error("offline");
      },
    ],
    ["HTTP failure", async () => new Response(null, { status: 404 })],
    ["invalid JSON", async () => new Response("not JSON")],
    ["invalid payload", async () => Response.json({ products: {} })],
  ])("falls back to composed packages on %s", async (_reason, send) => {
    const loader = await loadDevProducts(send);
    const packages = packageLoader([
      { packageName: "fixture-alpha", manifest, load: async () => productModule },
    ]);
    const [product] = buildCatalog([alpha], [loader, packages], shellOffer());
    expect(product!.source?.kind).toBe("package");
  });
});
