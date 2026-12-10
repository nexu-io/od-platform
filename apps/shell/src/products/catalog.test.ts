import { describe, expect, it, vi } from "vitest";
import type { ProductModule } from "@opendesignai/contracts";
import { shellOffer } from "../shell.ts";
import { buildCatalog, displayName, isLoadable, localize, navLinks } from "./catalog.ts";
import { loadProductModule, type ProductLoad } from "./load.ts";
import { remoteLoader } from "./remote-loader.ts";
import { packageLoader, type PackageProduct, type ProductLoader } from "./sources.ts";

const OFFER = shellOffer();
const MODULE: ProductModule = { mount: () => ({ unmount() {} }) };

function manifest(name: string, extra: { capabilities?: string[]; app?: unknown } = {}) {
  return {
    specVersion: "1",
    name,
    title: name.toUpperCase(),
    title_i18n: { "zh-CN": `${name} 中文` },
    version: "1.0.0",
    od: {
      kind: "product",
      capabilities: extra.capabilities ?? ["chrome@1"],
      ...(extra.app === null
        ? {}
        : {
            app: extra.app ?? {
              mount: { expose: "./App", version: "1" },
              nav: [
                { path: "/", label: "Home", label_i18n: { "zh-CN": "首页", ja: "ホーム" } },
                { path: "/explore", label: "Explore" },
              ],
            },
          }),
    },
  };
}

function pkg(product: unknown, load: () => Promise<unknown> = async () => MODULE): PackageProduct {
  return { packageName: "@example/product", manifest: product, load };
}

function catalog(
  entries: { name: string; features?: Record<string, boolean> }[],
  loaders: ProductLoader[],
) {
  return buildCatalog(entries, loaders, OFFER);
}

describe("buildCatalog", () => {
  const loader = packageLoader([
    pkg(manifest("alpha")),
    pkg(manifest("gamma", { capabilities: ["chrome@1", "models@1"] })),
    pkg(manifest("headless", { app: null })),
  ]);

  it("shows exactly the enabled products, with their switches", () => {
    const products = catalog(
      [{ name: "alpha", features: { banner: true } }, { name: "motion" }],
      [loader],
    );
    expect(products.map((p) => [p.name, p.basePath, p.features, isLoadable(p)])).toEqual([
      ["alpha", "/alpha", { banner: true }, true],
      ["motion", "/motion", {}, false],
    ]);
    expect(products[1]?.source).toBeUndefined();
  });

  it("keeps a product whose negotiation refuses, so its route can say why", () => {
    const [gamma] = catalog([{ name: "gamma" }], [loader]);
    expect(gamma?.negotiation?.outcome).toBe("missing-required-capabilities");
    expect(isLoadable(gamma!)).toBe(false);
  });

  it("gives a manifest without od.app no route", () => {
    expect(catalog([{ name: "headless" }], [loader])).toEqual([]);
  });

  it("asks the loaders in order", () => {
    const remote: ProductLoader = {
      sourceFor: (entry) =>
        entry.name === "alpha"
          ? { kind: "remote", manifest: manifest("alpha"), load: async () => MODULE }
          : undefined,
    };
    const [alpha] = catalog([{ name: "alpha" }], [remote, loader]);
    expect(alpha?.source?.kind).toBe("remote");
  });
});

describe("packageLoader", () => {
  it("loads only the module the manifest exposes", async () => {
    const load = vi.fn<() => Promise<unknown>>(async () => MODULE);
    const source = packageLoader([pkg(manifest("alpha"), load)]).sourceFor({ name: "alpha" });
    await expect(source?.load("./App")).resolves.toBe(MODULE);
    await expect(source?.load("./Other")).rejects.toThrow("exposes ./App, not ./Other");
    expect(load).toHaveBeenCalledOnce();
  });

  it("skips packages whose manifest has no name", () => {
    const loader = packageLoader([pkg({ od: {} })]);
    expect(loader.sourceFor({ name: "undefined" })).toBeUndefined();
  });
});

async function loadOf(source: PackageProduct | null, name = "alpha"): Promise<ProductLoad> {
  const [product] = catalog([{ name }], source ? [packageLoader([source])] : []);
  return loadProductModule(product!, new Map());
}

describe("loadProductModule", () => {
  it("loads the module once per product", async () => {
    const load = vi.fn<() => Promise<unknown>>(async () => MODULE);
    const [product] = catalog([{ name: "alpha" }], [packageLoader([pkg(manifest("alpha"), load)])]);
    const cache = new Map<string, Promise<ProductLoad>>();
    const first = await loadProductModule(product!, cache);
    const second = await loadProductModule(product!, cache);
    expect(first).toEqual({ status: "ready", module: MODULE });
    expect(second).toBe(first);
    expect(load).toHaveBeenCalledOnce();
  });

  it("explains every failure instead of throwing", async () => {
    await expect(loadOf(null)).resolves.toMatchObject({ status: "failed", reason: "unavailable" });
    await expect(
      loadOf(pkg(manifest("gamma", { capabilities: ["chrome@1", "models@1"] })), "gamma"),
    ).resolves.toEqual({
      status: "failed",
      reason: "refused",
      detail: "This shell does not offer models@1.",
    });
    await expect(loadOf(pkg({ name: "alpha" }))).resolves.toMatchObject({
      status: "failed",
      reason: "refused",
      detail: expect.stringContaining("The manifest is invalid"),
    });
    await expect(loadOf(pkg(manifest("alpha"), async () => ({ App: 1 })))).resolves.toEqual({
      status: "failed",
      reason: "invalid-module",
      detail: "./App does not export mount()",
    });
  });

  it("forgets a failed import so a later visit tries again", async () => {
    const load = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("chunk is gone"))
      .mockResolvedValue(MODULE);
    const [product] = catalog([{ name: "alpha" }], [packageLoader([pkg(manifest("alpha"), load)])]);
    const cache = new Map<string, Promise<ProductLoad>>();
    await expect(loadProductModule(product!, cache)).resolves.toEqual({
      status: "failed",
      reason: "import",
      detail: "chunk is gone",
    });
    await Promise.resolve();
    await expect(loadProductModule(product!, cache)).resolves.toMatchObject({ status: "ready" });
  });
});

describe("display texts", () => {
  const [alpha] = catalog([{ name: "alpha" }], [packageLoader([pkg(manifest("alpha"))])]);
  const [bare] = catalog([{ name: "motion" }], []);

  it("localizes by exact locale, then language, then the source text", () => {
    const texts = { "zh-CN": "简体", ja: "日本語" };
    expect(localize(texts, "source", "zh-CN")).toBe("简体");
    expect(localize(texts, "source", "zh-TW")).toBe("简体");
    expect(localize(texts, "source", "ja-JP")).toBe("日本語");
    expect(localize(texts, "source", "fr")).toBe("source");
    expect(localize(undefined, "source", "ja")).toBe("source");
  });

  it("names products by title_i18n, title, then name", () => {
    expect(displayName(alpha!, "zh-CN")).toBe("alpha 中文");
    expect(displayName(alpha!, "en")).toBe("ALPHA");
    expect(displayName(bare!, "en")).toBe("motion");
  });

  it("labels navigation with label_i18n", () => {
    expect(navLinks(alpha!, "ja")).toEqual([
      { href: "/alpha", label: "ホーム" },
      { href: "/alpha/explore", label: "Explore" },
    ]);
    expect(navLinks(bare!, "en")).toEqual([]);
  });
});

it.each(["game", "motion"])(
  "honors a document-bound unavailable %s instead of falling back to its package",
  (unavailable) => {
    const doc = {
      getElementById: (id: string) =>
        id === `od-${unavailable}-release` ? { textContent: "null" } : null,
      defaultView: { HTMLScriptElement: { supports: () => true } },
    } as unknown as Document;
    const products = buildCatalog(
      [{ name: "game" }, { name: "motion" }],
      [remoteLoader(doc), packageLoader([pkg(manifest("game")), pkg(manifest("motion"))])],
      OFFER,
    );
    for (const product of products) {
      expect(product.source?.kind).toBe(product.name === unavailable ? "remote" : "package");
      expect(isLoadable(product)).toBe(product.name !== unavailable);
    }
  },
);
