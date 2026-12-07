import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGateway } from "../apps/gateway/src/app.ts";
import { STARTUP_ASSET } from "../registry/document-startup.ts";
import { composeMotion } from "./compose-motion.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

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

function fixtureTarball(dir: string, withStartup = false) {
  const pkg = join(dir, "package");
  const dist = join(pkg, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@opendesignai/motion",
      private: true,
      type: "module",
      exports: { "./App": "./dist/App.js", "./open-design.json": "./dist/open-design.json" },
    }),
  );
  const manifest = readFileSync(fixtureManifest, "utf8");
  writeFileSync(join(pkg, "open-design.json"), manifest);
  const builtManifest = JSON.parse(manifest);
  if (withStartup) {
    builtManifest.name = "motion";
    builtManifest.od.app.loading = {
      version: "1",
      html: '<div class="motion-fixture-loading">Opening fixture…</div>',
      css: ".motion-fixture-loading{position:fixed}",
      providesHeader: true,
    };
    builtManifest.od.app.preload = ["./App"];
  }
  writeFileSync(join(dist, "open-design.json"), JSON.stringify(builtManifest));
  writeFileSync(
    join(dist, "App.js"),
    `
      import { createElement } from "react";
      if (typeof createElement !== "function") {
        throw new Error("Missing host React");
      }
      export function mount(element) {
        element.dataset.wasm = new URL("./kernel.wasm?no-inline", import.meta.url).href;
        const worker = new Worker(new URL("./task.js", import.meta.url), { type: "module" });
        return { unmount() { worker.terminate(); } };
      }
    `,
  );
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  writeFileSync(join(dist, "kernel.wasm"), wasm);
  writeFileSync(join(dist, "task.js"), 'self.postMessage("compose worker");');
  const tarball = join(dir, "motion.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", dir, "package"]);
  return { tarball, wasm };
}

it("serves the composed shell metadata and preserves packed worker and WASM resources", async () => {
  using dir = tempDirectory("compose-motion-");
  const { tarball, wasm } = fixtureTarball(dir.path, true);
  const output = join(dir.path, "shell");
  composeMotion({ tarball, outDir: output, buildDependencies: false });

  const gateway = createGateway({
    registry: {
      home: "/motion/explore",
      products: [{ name: "motion", serviceUrl: "http://motion.example" }],
      links: { test: "https://example.com/?q=</script><p>" },
    },
    shellDir: output,
  });
  const home = await gateway.request("/");
  expect(home.status).toBe(200);
  const html = await home.text();
  for (const path of [
    "/motion/explore",
    "/motion/templates?template=motion-e6ac921a-f56f-4170-a2be-938cec5d028b",
    "/motion/studios/game",
    "/model-hub/fable-5-2",
  ]) {
    const deepLink = await gateway.request(path, { headers: { Accept: "*/*" } });
    expect(deepLink.status).toBe(200);
    expect(await deepLink.text()).toBe(html);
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
  expect(html).toContain('<div id="root"><div data-od-startup="motion" role="status">');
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
  expect(app).toBeDefined();
  expect(html).toContain(`<link rel="modulepreload" href="/assets/${app}" crossorigin>`);
  expect(home.headers.get("link")).toBe(`</assets/${app}>; rel="modulepreload"; crossorigin`);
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
  expect(JSON.parse(readFileSync(join(output, ".vite/first-load.json"), "utf8"))).toMatchObject({
    violations: [],
  });
}, 30_000);

it("adds the required capability to the test build and preserves the packed manifest", () => {
  using dir = tempDirectory("compose-motion-capability-");
  const { tarball } = fixtureTarball(dir.path);
  const outDir = join(dir.path, "shell");
  const requireCapability = "fixture.future@17";
  composeMotion({ tarball, outDir, requireCapability, buildDependencies: false });

  const { "index.html": entry } = JSON.parse(
    readFileSync(join(outDir, ".vite/manifest.json"), "utf8"),
  ) as { "index.html": { file: string } };
  expect(readFileSync(join(outDir, entry.file), "utf8").includes(requireCapability)).toBe(true);
  const packed = execFileSync("tar", ["-xOzf", tarball, "package/dist/open-design.json"], {
    encoding: "utf8",
  });
  expect(JSON.parse(packed)).toEqual(JSON.parse(readFileSync(fixtureManifest, "utf8")));
}, 30_000);
