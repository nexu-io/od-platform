import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRegistry, validateRegistry } from "./registry.ts";

describe("validateRegistry", () => {
  it.each(["../../../registry/products.json", "../../../e2e/registry.json"])(
    "accepts the registry file %s",
    (file) => {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(validateRegistry(JSON.parse(text))).toEqual([]);
    },
  );

  it("accepts products with features, home and links", () => {
    expect(
      validateRegistry({
        products: [
          { name: "motion", serviceUrl: "https://motion.internal", features: { diskless: true } },
          { name: "game" },
        ],
        home: "/motion/explore",
        links: { mcpSetup: "/motion/mcp-setup", pricing: "https://open-design.ai/pricing" },
      }),
    ).toEqual([]);
  });

  it("lists every problem", () => {
    expect(
      validateRegistry({
        products: [
          { name: "Motion", serviceUrl: "ftp://x" },
          { name: "game", features: { arcade: "yes", "": true } },
          { name: "game" },
          "motion",
        ],
        home: "https://open-design.ai",
        links: { "mcp-setup": "//evil.example" },
      }),
    ).toEqual([
      "products[0].name must be a product name (a manifest `name`)",
      "products[0].serviceUrl must be an http: or https: URL",
      "products[1].features.arcade must be a boolean",
      'products[1].features: key "" must match ^[A-Za-z][A-Za-z0-9._-]{0,63}$',
      "products[2].name game is listed more than once",
      "products[3] must be an object",
      "home must be an in-app path such as /motion/explore",
      'links: key "mcp-setup" must match ^[a-z][A-Za-z0-9]{0,63}$',
      "links.mcp-setup must be an in-app path or an https: URL",
    ]);
    expect(validateRegistry([])).toEqual([
      "the registry must be an object with a `products` array",
    ]);
  });

  it("throws on an invalid file instead of serving part of it", () => {
    expect(() => parseRegistry('{"products":[{"name":"x","features":{"a":1}}]}')).toThrow(
      /products\[0\]\.features\.a must be a boolean/,
    );
    expect(parseRegistry('{"products":[]}')).toEqual({ products: [] });
  });
});
