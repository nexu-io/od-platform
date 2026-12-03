import { describe, expect, it } from "vitest";
import {
  enabledProducts,
  isProductManifest,
  parseCapabilityId,
  toPublicRegistry,
  type ProductRegistry,
} from "./index.ts";

describe("parseCapabilityId", () => {
  it("splits a name and a major version", () => {
    expect(parseCapabilityId("session@1")).toEqual({ name: "session", major: 1 });
  });

  it("rejects ids without a valid major version", () => {
    expect(parseCapabilityId("session")).toBeNull();
    expect(parseCapabilityId("session@0")).toBeNull();
    expect(parseCapabilityId("Session@1")).toBeNull();
  });
});

describe("registry", () => {
  const registry: ProductRegistry = {
    products: [{ name: "motion", serviceUrl: "http://motion:3000" }, { name: "game" }],
  };

  it("enables only products that have a service URL", () => {
    expect(enabledProducts(registry).map((product) => product.name)).toEqual(["motion"]);
  });

  it("never exposes service URLs to the browser", () => {
    expect(toPublicRegistry(registry)).toEqual({ products: [{ name: "motion" }] });
  });
});

describe("isProductManifest", () => {
  it("accepts a minimal product manifest", () => {
    expect(
      isProductManifest({
        specVersion: "1",
        name: "openmotion",
        version: "0.1.0",
        od: { kind: "product", capabilities: ["session@1"], optionalCapabilities: ["models@1"] },
      }),
    ).toBe(true);
  });

  it("rejects manifests with malformed capabilities", () => {
    expect(
      isProductManifest({
        specVersion: "1",
        name: "openmotion",
        version: "0.1.0",
        od: { kind: "product", capabilities: ["session"] },
      }),
    ).toBe(false);
  });
});
