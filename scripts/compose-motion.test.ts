import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { composeMotion } from "./compose-motion.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const root = join(import.meta.dirname, "..");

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

it("preserves relative worker and WASM resources from a packed product in the shell build", () => {
  using dir = tempDirectory("compose-motion-");
  const pkg = join(dir.path, "package");
  const dist = join(pkg, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@opendesignai/motion",
      private: true,
      type: "module",
      exports: { "./App": "./dist/App.js", "./open-design.json": "./open-design.json" },
    }),
  );
  copyFileSync(
    join(root, "fixtures/product-alpha/open-design.json"),
    join(pkg, "open-design.json"),
  );
  writeFileSync(
    join(dist, "App.js"),
    `
      import { requireExternal } from "./rolldown-runtime-test.js";
      if (typeof requireExternal("react").createElement !== "function") {
        throw new Error("Missing host React");
      }
      export function mount(element) {
        element.dataset.wasm = new URL("./kernel.wasm?no-inline", import.meta.url).href;
        const worker = new Worker(new URL("./task.js", import.meta.url), { type: "module" });
        return { unmount() { worker.terminate(); } };
      }
    `,
  );
  writeFileSync(
    join(dist, "rolldown-runtime-test.js"),
    `
      export function requireExternal(id) {
        if (typeof require === "function") return require(id);
        throw new Error("Calling \`require\` for " + id + " without require");
      }
    `,
  );
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  writeFileSync(join(dist, "kernel.wasm"), wasm);
  writeFileSync(join(dist, "task.js"), 'self.postMessage("compose worker");');
  const tarball = join(dir.path, "motion.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", dir.path, "package"]);
  const output = join(dir.path, "shell");
  composeMotion({ tarball, outDir: output, buildDependencies: false });
  const assets = join(output, "assets");
  const files = readdirSync(assets);
  const worker = files.find((file) => /^task-.*\.js$/.test(file));
  const kernel = files.find((file) => /^kernel-.*\.wasm$/.test(file));
  expect(worker).toBeDefined();
  expect(kernel).toBeDefined();
  const app = files.find((file) => /^App-.*\.js$/.test(file));
  expect(app).toBeDefined();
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
