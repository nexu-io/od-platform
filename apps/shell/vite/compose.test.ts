import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assert, describe, expect, it } from "vitest";
import { build, resolveConfig, type Plugin } from "vite";
import { STARTUP_ASSET, type DocumentStartup } from "../../../registry/document-startup.ts";
import { packageLoader, type PackageProduct } from "../src/products/sources.ts";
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

  it("preloads the actual mount facade and implementation and keeps startup markup in the document data", async ({
    onTestFinished,
  }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "od-preload-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const packageDir = join(root, "node_modules", "preload-fixture");
    const file = join(root, "composition.json");
    mkdirSync(packageDir, { recursive: true });
    const loading = {
      version: "1",
      html: "<div>Fixture startup</div>",
      css: "[data-od-startup]{color:green}",
      providesHeader: true,
    };
    writeFileSync(file, JSON.stringify({ products: ["preload-fixture"] }));
    writeFileSync(
      join(packageDir, "package.json"),
      JSON.stringify({
        exports: {
          "./open-design.json": "./open-design.json",
          "./App": "./mount.js",
          "./Extra": "./extra.js",
        },
      }),
    );
    writeFileSync(
      join(packageDir, "open-design.json"),
      JSON.stringify({
        specVersion: "1",
        name: "fixture",
        title: "Fixture",
        version: "1.0.0",
        od: {
          kind: "product",
          capabilities: [],
          app: {
            mount: { expose: "./App", version: "1" },
            preload: ["./App", "./Extra"],
            loading,
          },
        },
      }),
    );
    writeFileSync(join(root, "entry.js"), 'export { packageProducts } from "virtual:od-products";');
    writeFileSync(
      join(packageDir, "mount.js"),
      'import "./mount.css"; export function mount() { return "mount fixture"; }',
    );
    writeFileSync(join(packageDir, "mount.css"), "body { color: green; }");
    writeFileSync(join(packageDir, "extra.js"), 'export const extra = "extra fixture";');

    await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [composeProducts(file)],
      build: {
        manifest: true,
        cssCodeSplit: false,
        modulePreload: false,
        rolldownOptions: {
          input: join(root, "entry.js"),
          preserveEntrySignatures: "strict",
          experimental: { chunkOptimization: false },
          output: {
            codeSplitting: { groups: [{ name: "implementation", test: /(?:mount|extra)\.js$/ }] },
          },
        },
      },
    });

    const dist = join(root, "dist");
    const assets = readdirSync(join(dist, "assets"));
    const facade = assets.find((name) => name.startsWith("mount-") && name.endsWith(".js"));
    const implementation = assets.find((name) => name.startsWith("implementation-"));
    const extra = assets.find((name) => name.startsWith("extra-"));
    assert(facade && implementation && extra, assets.join(", "));
    expect(readFileSync(join(dist, "assets", facade), "utf8")).toContain(`./${implementation}`);
    const startup = JSON.parse(readFileSync(join(dist, STARTUP_ASSET), "utf8")) as DocumentStartup;
    expect(startup.fixture?.preload).toEqual([
      `/assets/${facade}`,
      `/assets/${implementation}`,
      `/assets/${extra}`,
    ]);
    const manifest = JSON.parse(
      readFileSync(join(dist, ".vite", "manifest.json"), "utf8"),
    ) as import("vite").Manifest;
    const mount = manifest["node_modules/preload-fixture/mount.js"];
    expect(mount?.file).toBe(`assets/${facade}`);
    expect(manifest["entry.js"]?.dynamicImports).toContain("node_modules/preload-fixture/mount.js");
    expect(mount?.imports?.map((id) => manifest[id]?.file)).toContain(`assets/${implementation}`);
    expect(startup.fixture?.loading).toEqual(loading);
    const entry = assets.find((name) => name.startsWith("entry-"));
    assert(entry);
    const url = pathToFileURL(join(dist, "assets", entry));
    const { packageProducts } = (await import(url.href)) as {
      packageProducts: PackageProduct[];
    };
    expect(packageProducts[0]?.providesHeader).toBe(true);
    const fallback = packageLoader(packageProducts).sourceFor({ name: "fixture" });
    expect(fallback).toMatchObject({
      kind: "package",
      providesHeader: true,
      load: expect.any(Function),
    });
    expect(fallback?.manifest).not.toHaveProperty("od.app.loading");
    assert(fallback);
    const loaded = (await fallback.load("./App")) as { mount: () => string };
    expect(loaded.mount()).toBe("mount fixture");
  });
});

it("selects the emitted Explore implementation as well as a zero-module facade", async ({
  onTestFinished,
}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "od-explore-facade-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const packageDir = join(root, "node_modules", "@opendesignai", "motion");
  const compositionFile = join(root, "composition.json");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(compositionFile, JSON.stringify({ products: ["@opendesignai/motion"] }));
  writeFileSync(
    join(packageDir, "package.json"),
    JSON.stringify({
      exports: {
        "./App": "./App.js",
        "./open-design.json": "./open-design.json",
        "./explore-startup.json": "./explore-startup.json",
      },
    }),
  );
  const manifest = JSON.parse(
    readFileSync(
      new URL("../../../fixtures/product-alpha/open-design.json", import.meta.url),
      "utf8",
    ),
  );
  manifest.name = "motion";
  manifest.od.app.preload = ["./App"];
  writeFileSync(join(packageDir, "open-design.json"), JSON.stringify(manifest));
  writeFileSync(
    join(packageDir, "App.js"),
    'import "./motionMount-abcdefgh.js"; export function mount() { return import("./Explore.js"); }',
  );
  writeFileSync(
    join(packageDir, "motionMount-abcdefgh.js"),
    'import "./motionMount.css"; globalThis.editor = () => import("./studioEditorCore-abcdefgh.js");',
  );
  writeFileSync(join(packageDir, "motionMount.css"), ".mount { color: blue; }");
  writeFileSync(
    join(packageDir, "studioEditorCore-abcdefgh.js"),
    'export const editor = "fixture";',
  );
  writeFileSync(
    join(packageDir, "Explore.js"),
    'import "./Explore.css"; export const explore = "fixture";',
  );
  writeFileSync(join(packageDir, "Explore.css"), ".explore { color: green; }");
  writeFileSync(
    join(packageDir, "explore-startup.json"),
    JSON.stringify({
      graph: {
        schema: 1,
        entry: "App.js",
        explore: "Explore.js",
        modules: [
          { file: "App.js", imports: ["motionMount-abcdefgh.js"], css: [] },
          { file: "motionMount-abcdefgh.js", imports: [], css: ["motionMount.css"] },
          { file: "Explore.js", imports: [], css: ["Explore.css"] },
        ],
      },
    }),
  );
  writeFileSync(join(root, "index.html"), '<script type="module" src="/entry.js"></script>');
  writeFileSync(
    join(root, "entry.js"),
    'import { packageProducts } from "virtual:od-products"; globalThis.products = packageProducts;',
  );
  await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [composeProducts(compositionFile)],
    build: {
      rolldownOptions: {
        preserveEntrySignatures: "strict",
        experimental: { chunkOptimization: false },
        output: {
          codeSplitting: {
            groups: [
              { name: "mountImplementation", test: /motionMount-abcdefgh\.js$/ },
              { name: "exploreImplementation", test: /Explore\.js$/ },
            ],
          },
        },
      },
    },
  });
  const startup = JSON.parse(
    readFileSync(join(root, "dist", STARTUP_ASSET), "utf8"),
  ) as DocumentStartup;
  const graph = startup.motion?.explore;
  assert(graph);
  assert(graph.editor?.core);
  expect(graph.editor.mount).toContain("mountImplementation");
  expect(graph.editor.style).toMatch(/\.css$/u);
  const { path: corePath, bytes } = graph.editor.core;
  expect(corePath).toContain("studioEditorCore");
  expect(readFileSync(join(root, "dist", corePath)).length).toBe(bytes);
  expect(graph.assets.map((asset) => asset.path)).not.toContain(corePath);
  expect(graph.explore).not.toBe(graph.explorePreload);
  expect(graph.explorePreload).toContain("exploreImplementation");
  expect(graph.assets.map(({ path }) => path)).toEqual(
    expect.arrayContaining([graph.explore, graph.explorePreload]),
  );
});
