import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Plugin } from "vite";
import { composeProducts } from "./compose.ts";

const composition = fileURLToPath(new URL("../../../e2e/composition.json", import.meta.url));

function generated(plugin: Plugin): string {
  const resolveId = plugin.resolveId as (source: string) => string | null;
  const load = plugin.load as (id: string) => string | null;
  const id = resolveId.call({} as never, "virtual:od-products") ?? "";
  return load.call({} as never, id) ?? "";
}

describe("composeProducts", () => {
  it("generates an empty list without a composition file", () => {
    expect(generated(composeProducts(undefined))).toBe("export const packageProducts = [\n\n];\n");
  });

  it("inlines each package's manifest and imports the module od.app.mount.expose names", () => {
    const code = generated(composeProducts(composition));
    for (const name of ["alpha", "beta", "gamma", "delta"]) {
      expect(code).toContain(`"name":"${name}"`);
      expect(code).toContain(`import("@opendesignai/fixture-product-${name}/App")`);
    }
  });
});
