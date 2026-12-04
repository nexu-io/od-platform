import { describe, expect, it, vi } from "vitest";
import type { PublicRegistry } from "@open-design/contracts";
import type { ShellProduct } from "./products/catalog.ts";
import type { HistoryCoordinator } from "./routing/history.ts";
import { createShell, resolveHome, shellOffer } from "./shell.ts";

function product(name: string, loadable: boolean): ShellProduct {
  return {
    name,
    basePath: `/${name}`,
    features: {},
    source: undefined,
    negotiation: loadable
      ? {
          load: true,
          outcome: "load",
          problems: [],
          missingRequired: [],
          missingOptional: [],
          unknownFields: [],
        }
      : undefined,
    manifest: loadable ? ({ name, od: { app: {} } } as ShellProduct["manifest"]) : undefined,
  } as ShellProduct;
}

const history = {} as HistoryCoordinator;

function shellFor(registry: PublicRegistry) {
  const setDocumentTitle = vi.fn<(title: string) => void>();
  const shell = createShell({
    registry,
    loaders: [],
    history,
    locale: "en",
    ask: () => true,
    setDocumentTitle,
    defaultTitle: "OpenDesign",
  });
  return { shell, setDocumentTitle };
}

describe("resolveHome", () => {
  const products = [product("motion", false), product("alpha", true)];

  it("uses the registry's home when it leads into an enabled product", () => {
    expect(resolveHome("/alpha/explore?tab=new", products)).toBe("/alpha/explore?tab=new");
  });

  it("falls back to the first product that can load, then the first product", () => {
    expect(resolveHome("/game/explore", products)).toBe("/alpha");
    expect(resolveHome(undefined, [product("motion", false)])).toBe("/motion");
    expect(resolveHome("/motion", [])).toBeNull();
  });
});

describe("shellOffer", () => {
  it("offers every capability B2a provides, at spec version 1", () => {
    const offer = shellOffer("en");
    expect(offer.specVersion).toBe("1");
    expect(offer.capabilities.map((c) => c.name).toSorted()).toEqual([
      "billing",
      "chrome",
      "events",
      "i18n",
      "projects",
      "session",
      "storage",
      "tracking",
    ]);
  });
});

describe("createShell", () => {
  it("gives each product its own switches from the registry", () => {
    const { shell } = shellFor({
      products: [{ name: "motion" }, { name: "constructor" }],
      productFeatures: { motion: { diskless: true } },
    });
    expect(shell.products.map((p) => [p.name, p.features])).toEqual([
      ["motion", { diskless: true }],
      ["constructor", {}],
    ]);
  });

  it("redirects old URLs only into products this environment enables", () => {
    const location = { pathname: "/editor/p_1", search: "?from=mail", hash: "#top" };
    expect(shellFor({ products: [{ name: "motion" }] }).shell.redirect(location)).toBe(
      "/motion/editor/p_1?from=mail#top",
    );
    expect(shellFor({ products: [{ name: "alpha" }] }).shell.redirect(location)).toBeNull();
  });

  it("keeps the registry's links and has no navigation until connected", () => {
    const { shell } = shellFor({ products: [], links: { mcpSetup: "/motion/mcp-setup" } });
    expect(shell.links).toEqual({ mcpSetup: "/motion/mcp-setup" });
    expect(shell.home).toBeNull();
    expect(() => shell.navigation.navigate("/")).toThrow("not connected");
  });

  it("lets only the mounted product set the title, and resets it when that product leaves", async () => {
    const { shell, setDocumentTitle } = shellFor({
      products: [{ name: "alpha" }, { name: "beta" }],
    });
    const release = shell.sessions.register("alpha", {
      emit: () => 0,
      disposed: Promise.resolve(),
    });
    const invoke = async (name: string, title: string | null) => {
      const chrome = shell.providersFor(name).find((p) => p.id === "chrome@1");
      await chrome?.methods.setTitle?.({ title }, { product: name, emit: () => 0 });
    };
    await invoke("beta", "Beta");
    await invoke("alpha", "Alpha editor");
    shell.resetTitle("beta");
    release();
    shell.resetTitle("alpha");
    expect(setDocumentTitle.mock.calls).toEqual([["Alpha editor"], ["OpenDesign"]]);
  });
});
