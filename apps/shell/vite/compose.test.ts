import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveConfig, type Plugin } from "vite";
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

  it("excludes composed products from prebundling and allows their real directories", async ({
    onTestFinished,
  }) => {
    const workdir = realpathSync(mkdtempSync(join(tmpdir(), "od-composition-")));
    onTestFinished(() => rmSync(workdir, { recursive: true, force: true }));
    const alpha = join(workdir, "alpha");
    const manifest = new URL("../../../fixtures/product-alpha/open-design.json", import.meta.url);
    const scope = join(workdir, "node_modules", "@opendesignai");
    const file = join(workdir, "composition.json");
    const packageName = "@opendesignai/fixture-product-alpha";
    mkdirSync(join(alpha, "dist"), { recursive: true });
    copyFileSync(manifest, join(alpha, "dist", "open-design.json"));
    writeFileSync(
      join(alpha, "package.json"),
      JSON.stringify({ exports: { "./open-design.json": "./dist/open-design.json" } }),
    );
    mkdirSync(scope, { recursive: true });
    symlinkSync(alpha, join(scope, "fixture-product-alpha"), "junction");
    writeFileSync(file, JSON.stringify({ products: [packageName] }));

    const root = fileURLToPath(new URL("..", import.meta.url));
    const empty = await resolveConfig(
      { root, configFile: false, plugins: [composeProducts(undefined)] },
      "serve",
    );
    const composed = await resolveConfig(
      { root, configFile: false, plugins: [composeProducts(file)] },
      "serve",
    );
    expect(composed.optimizeDeps.exclude).toContain(packageName);
    expect(composed.server.fs.allow).toEqual(
      expect.arrayContaining([...empty.server.fs.allow, alpha]),
    );
    expect(empty.optimizeDeps.exclude ?? []).not.toContain(packageName);
    expect(empty.server.fs.allow).not.toContain(alpha);
  });
});
