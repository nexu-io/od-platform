import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGateway } from "../apps/gateway/src/app.ts";
import { readMotionHost } from "../apps/gateway/src/motion-metadata.ts";
import { SHARED_BUILD_FILE } from "../registry/motion-delivery.ts";
import { STARTUP_ASSET } from "../registry/document-startup.ts";
import { buildStagingGraphs, checkedStagingGraph } from "./releases/staging-graphs.ts";
import {
  STAGING_ARCHIVE_BUCKET,
  STAGING_GAME_ARTIFACT_PUBLISHER,
  STAGING_SHELL_PUBLISHER,
  STAGING_REGION,
} from "../registry/staging-release.ts";
import { buildMotionArtifact } from "./lib/motion-artifact.ts";
import { composeMotion } from "./compose-motion.ts";
import { shellAssetHashes, fileSha256 } from "./lib/gateway-inventory.ts";
import { sha256, readSymbolManifest } from "./lib/symbol-manifest.ts";
import { tempDirectory } from "./lib/temp-directory.ts";
import type { DocumentStartup } from "../registry/document-startup.ts";

const root = join(import.meta.dirname, "..");
const fixtureManifest = join(root, "fixtures/product-alpha/open-design.json");

function compose(...args: string[]) {
  return spawnSync(process.execPath, [join(root, "scripts/compose-motion.ts"), ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

it.each([[], ["--tarball", "motion.tgz", "--motion-dir", "motion"]])(
  "rejects CLI arguments without a unique input (%j)",
  (...args) => {
    const result = compose(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Specify exactly one of --motion-dir");
  },
);

it("requires a separate output directory for a test capability override", () => {
  const result = compose("--tarball", "motion.tgz", "--require-capability", "fixture.future@17");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("test-only and needs a separate --out-dir");
});

function fixtureTarball(dir: string, withStartup = false, withRoute = false) {
  const pkg = join(dir, "package");
  const dist = join(pkg, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@opendesignai/motion",
      private: true,
      type: "module",
      peerDependencies: {
        react: "^19.2.0",
        "react-dom": "^19.2.0",
        "react-router": "^8.5.0",
        "@opendesignai/contracts": "0.1.0-alpha.1",
        "@opendesignai/shell-sdk": "0.1.0-alpha.1",
      },
      exports: {
        "./App": "./dist/App.js",
        "./BootHelper": "./dist/boot.browser.js",
        "./VersionedHelper": "./dist/boot@2.browser.js",
        "./open-design.json": "./dist/open-design.json",
        ...(withRoute && { "./explore-startup.json": "./dist/explore-startup.json" }),
      },
    }),
  );
  const manifest = readFileSync(fixtureManifest, "utf8");
  writeFileSync(join(pkg, "open-design.json"), manifest);
  const builtManifest = JSON.parse(manifest);
  if (withStartup) {
    builtManifest.name = "motion";
    builtManifest.od.capabilities.push("models@1");
    builtManifest.od.app.loading = {
      version: "1",
      html: '<div class="motion-fixture-loading" role="status">Opening fixture…</div>',
      css: "[data-od-startup] .motion-fixture-loading{position:fixed}",
      providesHeader: true,
    };
    builtManifest.od.app.preload = ["./App", "./BootHelper", "./VersionedHelper"];
  }
  writeFileSync(join(dist, "open-design.json"), JSON.stringify(builtManifest));
  writeFileSync(join(dist, "boot.browser.js"), 'export const boot = "startup helper";');
  writeFileSync(join(dist, "boot@2.browser.js"), 'export const boot = "versioned startup helper";');
  writeFileSync(
    join(dist, "App.js"),
    `
      import { createElement } from "react";
      ${withRoute ? 'import { createRoot } from "react-dom/client"; if (typeof createRoot !== "function") throw new Error("Missing host renderer");' : ""}
      if (typeof createElement !== "function") {
        throw new Error("Missing host React");
      }
      export function mount(element) {
        ${withRoute ? 'element.addEventListener("click", () => import("./ExploreStudios-fixture.js").then(({ view }) => element.textContent = view));' : ""}
        element.dataset.wasm = new URL("./kernel.wasm?no-inline", import.meta.url).href;
        const worker = new Worker(new URL("./task.js", import.meta.url), { type: "module" });
        return { unmount() { worker.terminate(); } };
      }
    `,
  );
  if (withRoute) {
    writeFileSync(
      join(dist, "ExploreStudios-fixture.js"),
      'import "./Explore.css"; import { viewName } from "./route-shared.js"; export const view = viewName;',
    );
    writeFileSync(join(dist, "route-shared.js"), 'export const viewName = "Explore fixture";');
    writeFileSync(join(dist, "Explore.css"), ".explore { color: green; }");
    writeFileSync(
      join(dist, "explore-startup.json"),
      JSON.stringify({
        graph: {
          schema: 1,
          entry: "App.js",
          explore: "ExploreStudios-fixture.js",
          modules: [
            { file: "App.js", imports: [], css: [] },
            {
              file: "ExploreStudios-fixture.js",
              imports: ["route-shared.js"],
              css: ["Explore.css"],
            },
            { file: "route-shared.js", imports: [], css: [] },
          ],
        },
      }),
    );
  }
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  writeFileSync(join(dist, "kernel.wasm"), wasm);
  writeFileSync(join(dist, "task.js"), 'self.postMessage("compose worker");');
  const maps = join(dir, "motion-package-sourcemaps");
  mkdirSync(maps);
  const files = Object.fromEntries(
    readdirSync(dist)
      .filter((file) => file.endsWith(".js"))
      .map((file) => {
        const source = readFileSync(join(dist, file), "utf8");
        const map = JSON.stringify({
          version: 3,
          file,
          sources: ["../src/" + file],
          sourcesContent: [source],
          names: [],
          mappings: source
            .split("\n")
            .map((_, index) => (index ? "AACA" : "AAAA"))
            .join(";"),
        });
        writeFileSync(join(maps, file + ".map"), map);
        return [file, { jsSha256: sha256(source), mapSha256: sha256(map) }];
      }),
  );
  writeFileSync(
    join(maps, "manifest.json"),
    JSON.stringify({ sourceCommit: "a".repeat(40), files }),
  );
  const tarball = join(dir, "motion.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", dir, "package"]);
  return { tarball, wasm };
}

it("serves the composed shell metadata and preserves packed worker and WASM resources", async () => {
  using dir = tempDirectory("compose-motion-");
  const { tarball, wasm } = fixtureTarball(dir.path, true);
  const output = join(dir.path, "shell");
  composeMotion({
    tarball,
    outDir: output,
    buildDependencies: false,
    symbolsDir: join(dir.path, "symbols"),
  });

  const gateway = createGateway({
    registry: {
      services: { product: "/product-service" },
      products: [
        { name: "motion", serviceUrl: "http://motion.example" },
        { name: "explore", serviceUrl: "http://explore.example" },
      ],
      links: { test: "https://example.com/?q=</script><p>" },
    },
    shellDir: output,
  });
  const home = await gateway.request("/");
  expect(home.status).toBe(200);
  const html = await home.text();
  const exploreHtml = html.replace(
    '<div data-od-startup="motion">',
    '<div data-od-startup="motion" data-od-startup-route="explore">',
  );
  for (const path of [
    "/motion/explore",
    "/motion/templates?template=motion-e6ac921a-f56f-4170-a2be-938cec5d028b",
    "/motion/studios/game",
    "/model-hub/fable-5-2",
  ]) {
    const deepLink = await gateway.request(path, { headers: { Accept: "*/*" } });
    expect(deepLink.status).toBe(200);
    expect(await deepLink.text()).toBe(path === "/motion/explore" ? exploreHtml : html);
  }
  expect(html).toContain("<title>OpenDesign Motion — AI Video &amp; Motion Design</title>");
  expect(html).toContain('name="description"');
  expect(html).toContain('name="application-name" content="OpenDesign Motion"');
  expect(html).toContain('name="robots" content="noindex, nofollow"');
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).toContain('property="og:image"');
  expect(html).toContain('property="og:locale" content="zh_CN"');
  expect(html).toContain("viewport-fit=cover");
  expect(html).toContain('name="color-scheme" content="light dark"');
  expect(html).toContain('data-light="#f4f4f4" data-dark="#0c0d0e"');
  expect(html).toContain('href="/design-system/brand/favicon-32.png"');
  expect(html).toContain('href="/design-system/brand/favicon.svg?v=2"');
  expect(html).toContain('href="/design-system/brand/apple-touch-icon.png"');
  expect(html).toContain(
    '<div id="root"><div data-od-startup="motion"><div class="motion-fixture-loading" role="status">',
  );
  expect(html).toContain(".motion-fixture-loading{position:fixed}");
  const registry = html.match(/<script type="application\/json" id="od-public-registry">([^<]*)/);
  expect(JSON.parse(registry?.[1] ?? "")).toEqual(
    await (await gateway.request("/__od/registry")).json(),
  );
  expect(html).not.toContain("http://motion.example");
  expect(html).not.toContain("q=</script>");
  const settings = await gateway.request("/settings/account");
  expect(settings.headers.has("link")).toBe(false);
  expect(await settings.text()).not.toContain("data-od-startup=");
  for (const location of ["/?page=settings&section=account", "/explore"]) {
    const response = await gateway.request(location);
    expect(response.headers.has("link")).toBe(false);
    expect(await response.text()).not.toContain("data-od-startup=");
  }
  const games = createGateway({
    registry: {
      services: { product: "/product-service" },
      products: [
        { name: "motion", serviceUrl: "http://motion.example" },
        { name: "game", serviceUrl: "http://game.example" },
      ],
    },
    shellDir: output,
  });
  const oldGame = await games.request("/motion/studios/game/42");
  expect(oldGame.headers.has("link")).toBe(true);
  expect(await oldGame.text()).toContain('data-od-startup="motion"');
  const disconnected = createGateway({
    registry: { products: [{ name: "motion", serviceUrl: "http://motion.example" }] },
    shellDir: output,
  });
  const unavailable = await disconnected.request("/motion/explore");
  expect(unavailable.headers.has("link")).toBe(false);
  expect(await unavailable.text()).not.toContain("data-od-startup=");
  const head = await gateway.request("/", { method: "HEAD" });
  expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(html)));
  expect(await head.text()).toBe("");

  const assets = join(output, "assets");
  const files = readdirSync(assets);
  const worker = files.find((file) => /^task-.*\.js$/.test(file));
  const kernel = files.find((file) => /^kernel-.*\.wasm$/.test(file));
  expect(worker).toBeDefined();
  expect(kernel).toBeDefined();
  const app = files.find((file) => /^App-.*\.js$/.test(file));
  const helper = files.find((file) => /^boot\.browser-.*\.js$/.test(file));
  const versioned = files.find((file) => /^boot@2\.browser-.*\.js$/.test(file));
  expect(app).toBeDefined();
  expect(helper).toBeDefined();
  expect(versioned).toBeDefined();
  const preload = [app, helper, versioned].map((file) => `/assets/${file}`);
  for (const href of preload) {
    expect(html).toContain(`<link rel="modulepreload" href="${href}" crossorigin>`);
    expect((await gateway.request(href)).status).toBe(200);
  }
  expect(home.headers.get("link")).toBe(
    preload.map((href) => `<${href}>; rel="modulepreload"; crossorigin`).join(", "),
  );
  expect(await (await gateway.request(`/${STARTUP_ASSET}`)).text()).not.toContain(
    "motion-fixture-loading",
  );
  const appPath = join(assets, app!);
  const appCode = readFileSync(appPath, "utf8");
  const startup = spawnSync(process.execPath, [appPath], { encoding: "utf8" });
  assert.equal(startup.status, 0, startup.stderr);
  expect(appCode).toContain(`/assets/${worker}`);
  expect(appCode).toContain(`/assets/${kernel}`);
  expect(readFileSync(join(assets, kernel!))).toEqual(wasm);
  expect(readFileSync(join(assets, worker!), "utf8")).toContain("compose worker");
  const manifest = readSymbolManifest(join(dir.path, "symbols"));
  expect(manifest.files[`assets/${worker}`]?.debugId).toBeDefined();
  const workerMap = JSON.parse(
    readFileSync(join(dir.path, "symbols", "assets", worker! + ".map"), "utf8"),
  );
  expect(workerMap.sources).toContain("app:///motion/packages/motion/src/task.js");
  expect(JSON.parse(readFileSync(join(output, ".vite/first-load.json"), "utf8"))).toMatchObject({
    firstLoad: {
      files: expect.arrayContaining([expect.objectContaining({ file: `assets/${helper}` })]),
    },
    violations: [],
  });
  rmSync(join(output, ".vite"), { recursive: true });
  const stripped = await gateway.request("/motion/explore");
  expect(stripped.headers.get("link")).toBe(home.headers.get("link"));
  expect(await stripped.text()).toBe(exploreHtml);
}, 30_000);

it("preserves the packed manifest and skips startup hints for a refused capability", async () => {
  using dir = tempDirectory("compose-motion-capability-");
  const { tarball } = fixtureTarball(dir.path, true, true);
  const outDir = join(dir.path, "shell");
  const requireCapability = "fixture.future@17";
  composeMotion({
    tarball,
    outDir,
    requireCapability,
    buildDependencies: false,
    symbolsDir: join(dir.path, "symbols"),
  });

  const { "index.html": entry } = JSON.parse(
    readFileSync(join(outDir, ".vite/manifest.json"), "utf8"),
  ) as { "index.html": { file: string } };
  expect(readFileSync(join(outDir, entry.file), "utf8").includes(requireCapability)).toBe(true);
  const packed = execFileSync("tar", ["-xOzf", tarball, "package/dist/open-design.json"], {
    encoding: "utf8",
  });
  expect(JSON.parse(packed).od.capabilities).not.toContain(requireCapability);
  const gateway = createGateway({
    registry: { products: [{ name: "motion", serviceUrl: "http://motion.example" }] },
    shellDir: outDir,
  });
  const refused = await gateway.request("/motion/explore");
  expect(refused.headers.has("link")).toBe(false);
  expect(await refused.text()).not.toContain("data-od-startup=");
}, 30_000);

it("maps the packed Explore graph to actual composed facade, implementation and style filenames", async () => {
  using dir = tempDirectory("compose-motion-route-");
  const { tarball } = fixtureTarball(dir.path, true, true);
  const outDir = join(dir.path, "shell");
  composeMotion({
    tarball,
    outDir,
    buildDependencies: false,
    symbolsDir: join(dir.path, "symbols"),
  });
  const startup = JSON.parse(readFileSync(join(outDir, STARTUP_ASSET), "utf8")) as DocumentStartup;
  const graph = startup.motion?.explore;
  assert(graph);
  expect(graph.explore).toMatch(/^\/assets\/ExploreStudios-fixture-[\w-]{8}\.js$/);
  expect(graph.mount).toMatch(/^\/assets\/App-[\w-]{8}\.js$/);
  expect(graph.assets.some(({ path }) => path.endsWith(".css"))).toBe(true);
  for (const { path, bytes } of graph.assets) {
    expect(readFileSync(join(outDir, path)).byteLength).toBe(bytes);
  }
  const gateway = createGateway({
    registry: {
      home: "/motion/explore",
      services: { product: "/product-service" },
      products: [{ name: "motion", serviceUrl: "http://fixture.invalid" }],
    },
    shellDir: outDir,
  });
  const html = await (await gateway.request("/")).text();
  expect(html).toContain(
    `<link rel="modulepreload" href="${graph.explore}" crossorigin fetchpriority="low">`,
  );
  const css = graph.assets.find(({ path }) => path.endsWith(".css"));
  assert(css);
  expect(html).toContain(
    `<link rel="preload" as="style" href="${css.path}" crossorigin fetchpriority="low">`,
  );
  expect(await (await gateway.request("/motion/editor")).text()).not.toContain(graph.explore);
}, 30_000);

it("composes route metadata with independent Motion delivery and host shared modules", async () => {
  using dir = tempDirectory("compose-motion-remote-route-");
  const { tarball } = fixtureTarball(dir.path, true, true);
  const outDir = join(dir.path, "shell");
  const artifact = join(dir.path, "release");
  composeMotion({
    tarball,
    outDir,
    artifact,
    mode: "remote",
    remoteSymbolsDir: join(dir.path, "remote-symbols"),
    source: "a".repeat(40),
    buildDependencies: false,
    symbolsDir: join(dir.path, "symbols"),
  });
  const startup = JSON.parse(readFileSync(join(outDir, STARTUP_ASSET), "utf8")) as DocumentStartup;
  expect(startup.motion?.explore?.assets.length).toBeGreaterThan(0);
  const host = readMotionHost(JSON.parse(readFileSync(join(outDir, SHARED_BUILD_FILE), "utf8")));
  expect(host.startup?.map(({ url }) => url)).toContain(host.imports.react.url);
  const release = JSON.parse(readFileSync(join(artifact, "release.json"), "utf8"));
  expect(release.routes.explore.modules.length).toBeGreaterThan(
    release.routes.default.modules.length,
  );
  expect(release.source).toBe("a".repeat(40));
  const symbols = readSymbolManifest(join(dir.path, "remote-symbols"));
  expect(symbols.release.name).toBe(`motion@${release.version}`);
  for (const [file, receipt] of Object.entries(symbols.files)) {
    expect(receipt.url).toBe(`/__od/motion/${release.version}/${file}`);
    expect(receipt.jsSha256).toBe(release.files[file]);
  }
  const graphs = join(dir.path, "staging-graphs");
  const receipt = await buildStagingGraphs(
    outDir,
    artifact,
    graphs,
    "sha256:" + "a".repeat(64),
    "b".repeat(40),
    release.source,
  );
  expect(receipt.gameN).not.toBe(receipt.gamePrevious);
  expect(Object.keys(receipt.hostFiles).length).toBeGreaterThan(10);
  const motion = await checkedStagingGraph(join(graphs, "motion"), "motion");
  expect(motion.files).toEqual(release.files);
  await verifyStagingArchive(dir.path, graphs, outDir, receipt);
  const asset = Object.keys(receipt.hostFiles)[0]!;
  writeFileSync(join(outDir, asset), "changed");
  await expect(
    buildStagingGraphs(
      outDir,
      artifact,
      join(dir.path, "rejected"),
      "sha256:" + "a".repeat(64),
      "b".repeat(40),
      release.source,
    ),
  ).rejects.toThrow("host asset does not match");
}, 30_000);

it("rejects a mismatched private package map before writing a composed artifact", () => {
  using dir = tempDirectory("compose-motion-corrupt-map-");
  const { tarball } = fixtureTarball(dir.path);
  writeFileSync(join(dir.path, "motion-package-sourcemaps", "App.js.map"), "{}");
  const outDir = join(dir.path, "shell");
  const symbolsDir = join(dir.path, "symbols");
  expect(() => composeMotion({ tarball, outDir, symbolsDir, buildDependencies: false })).toThrow(
    "Command failed",
  );
  expect(existsSync(outDir)).toBe(false);
  expect(existsSync(symbolsDir)).toBe(false);
}, 30_000);

it("stages an artifact-only release explicitly without building a host", () => {
  using dir = tempDirectory("compose-motion-artifact-only-");
  const { tarball } = fixtureTarball(dir.path, true, true);
  const outDir = join(dir.path, "shell");
  const artifact = join(dir.path, "release");
  const remoteSymbolsDir = join(dir.path, "remote-symbols");
  composeMotion({
    tarball,
    outDir,
    artifact,
    remoteSymbolsDir,
    mode: "artifact",
    source: "a".repeat(40),
    buildDependencies: false,
  });
  expect(existsSync(outDir)).toBe(false);
  const release = JSON.parse(readFileSync(join(artifact, "release.json"), "utf8")) as {
    version: string;
  };
  expect(readSymbolManifest(remoteSymbolsDir).release.digest).toBe(release.version);
}, 30_000);

it("hands off only public ESM and Vite metadata for Test Motion signing", async () => {
  using dir = tempDirectory("compose-motion-test-");
  const { tarball } = fixtureTarball(dir.path, true, true);
  const dist = join(dir.path, "distribution");
  const source = "a".repeat(40);
  const outDir = join(dir.path, "shell");
  composeMotion({
    tarball,
    outDir,
    artifact: dist,
    mode: "distribution",
    source,
    remoteSymbolsDir: join(dir.path, "symbols"),
    buildDependencies: false,
  });
  expect(existsSync(outDir)).toBe(false);
  expect(existsSync(join(dist, "release.json"))).toBe(false);
  const release = join(dir.path, "release");
  const version = await buildMotionArtifact(dist, release, source, "motion", "test");
  expect(JSON.parse(readFileSync(join(release, "release.json"), "utf8"))).toMatchObject({
    version,
    source,
    manifest: { name: "motion" },
  });
  expect(existsSync(join(release, "files", ".vite"))).toBe(false);
  writeFileSync(join(dist, "index.html"), "unservable");
  await expect(
    buildMotionArtifact(dist, join(dir.path, "bad"), source, "motion", "test"),
  ).rejects.toThrow("Unsupported Test App asset");
}, 30_000);

const assumed = (arn: string) =>
  arn.replace("arn:aws:iam::", "arn:aws:sts::").replace(":role/", ":assumed-role/") + "/fixture";

async function verifyStagingArchive(
  fixtureRoot: string,
  graphs: string,
  shell: string,
  receipt: Awaited<ReturnType<typeof buildStagingGraphs>>,
) {
  const versions = [receipt.gamePrevious, receipt.gameN];
  const assets = shellAssetHashes(join(shell, "assets"));
  const inventory = { schema: 1, assets };
  writeFileSync(join(shell, "release-manifest.json"), JSON.stringify(inventory));

  const bucket = join(fixtureRoot, "staging-bucket");
  const log = join(fixtureRoot, "archive-calls");
  writeFileSync(
    join(fixtureRoot, "aws"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
const opt = name => args[args.indexOf(name) + 1];
if (args[0] === "sts") {
  console.log(JSON.stringify({ Account: "186593931982", Arn: process.env.FIXTURE_ROLE }));
  process.exit(0);
}
assert.equal(opt("--bucket"), "${STAGING_ARCHIVE_BUCKET}");
assert.equal(opt("--region"), "${STAGING_REGION}");
const key = opt("--key");
const shell = process.env.FIXTURE_ROLE.includes("gateway-assets-publisher/");
assert(shell ? key.startsWith("assets/") || key.startsWith("app-releases/staging/motion/") : key.startsWith("app-releases/staging/game/"));
const object = path.join(process.env.FIXTURE_BUCKET, key);
const operation = args[args.indexOf("s3api") + 1];
fs.appendFileSync(process.env.FIXTURE_LOG, operation + " " + key + "\\n");
if (operation === "put-object") {
  assert.equal(opt("--if-none-match"), "*");
  if (process.env.PUT_ERROR) {
    console.error("An error occurred (AccessDenied) when calling the PutObject operation");
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(object), { recursive: true });
  if (fs.existsSync(object)) {
    console.error("An error occurred (PreconditionFailed) when calling the PutObject operation");
    process.exit(1);
  }
  fs.copyFileSync(opt("--body"), object, fs.constants.COPYFILE_EXCL);
} else if (operation === "get-object") {
  fs.copyFileSync(object, args.at(-1));
} else process.exit(2);
`,
    { mode: 0o755 },
  );
  const role = assumed(STAGING_GAME_ARTIFACT_PUBLISHER);
  const shellRole = assumed(STAGING_SHELL_PUBLISHER);
  const run = (overrides: Record<string, string> = {}, scope = "game") =>
    spawnSync(
      process.execPath,
      [
        "scripts/releases/staging-archive.ts",
        scope,
        graphs,
        ...(scope === "shell" ? [shell, receipt.image] : []),
      ],
      {
        env: {
          PATH: fixtureRoot + ":/usr/bin:/bin",
          OD_ASSET_ARCHIVE_BUCKET: STAGING_ARCHIVE_BUCKET,
          OD_ASSET_ARCHIVE_REGION: STAGING_REGION,
          AWS_ACCESS_KEY_ID: "fixture",
          AWS_SECRET_ACCESS_KEY: "fixture",
          AWS_SESSION_TOKEN: "fixture",
          FIXTURE_ROLE: role,
          FIXTURE_BUCKET: bucket,
          FIXTURE_LOG: log,
          ...overrides,
        },
        encoding: "utf8",
      },
    );
  expect(run({ OD_ASSET_ARCHIVE_BUCKET: "foreign" }).status).toBe(1);
  expect(run({ FIXTURE_ROLE: role.replace("staging", "test") }).status).toBe(1);
  expect(run({}, "shell").status).toBe(1);
  expect(run({ FIXTURE_ROLE: shellRole }).status).toBe(1);
  expect(existsSync(log)).toBe(false);
  const denied = run({ FIXTURE_ROLE: shellRole, PUT_ERROR: "1" }, "shell");
  expect(denied.status).toBe(1);
  expect(denied.stderr).toContain("AccessDenied");
  const manifestKey = `assets/.od-releases/${receipt.image}/manifest.json`;
  expect(existsSync(join(bucket, manifestKey))).toBe(false);
  const shellRun = run({ FIXTURE_ROLE: shellRole }, "shell");
  expect({ status: shellRun.status, stderr: shellRun.stderr }).toEqual({ status: 0, stderr: "" });
  const shellCalls = readFileSync(log, "utf8").trim().split("\n");
  expect(shellCalls.at(-1)).toBe("get-object " + manifestKey);
  expect(JSON.parse(readFileSync(join(bucket, manifestKey), "utf8"))).toEqual({
    ...inventory,
    releaseId: receipt.image,
  });
  for (const [file, hash] of Object.entries(assets)) {
    expect(fileSha256(join(bucket, file))).toBe(hash);
    expect(shellCalls).toContain("get-object " + file);
  }
  expect(
    await checkedStagingGraph(
      join(bucket, "app-releases/staging/motion", receipt.motion),
      "motion",
    ),
  ).toEqual(await checkedStagingGraph(join(graphs, "motion"), "motion"));
  const first = run();
  expect({ status: first.status, stderr: first.stderr }).toEqual({ status: 0, stderr: "" });
  const replay = run();
  expect({ status: replay.status, stderr: replay.stderr }).toEqual({ status: 0, stderr: "" });
  const calls = readFileSync(log, "utf8").trim().split("\n");
  for (const [index, version] of versions.entries()) {
    const local = join(graphs, index === 0 ? "game-previous" : "game-n");
    const remote = join(bucket, "app-releases/staging/game", version);
    const expected = await checkedStagingGraph(local, "game");
    expect(await checkedStagingGraph(remote, "game")).toEqual(expected);
    const prefix = "put-object app-releases/staging/game/" + version + "/";
    expect(
      calls
        .filter((call) => call.startsWith(prefix))
        .slice(0, 3)
        .at(-1),
    ).toBe(prefix + "release.json");
  }
  writeFileSync(
    join(bucket, "app-releases/staging/game", versions[0]!, "files/version.js"),
    "wrong",
  );
  const corrupt = run();
  expect(corrupt.status).toBe(1);
  expect(corrupt.stderr).toContain("archive digest mismatch");
}
