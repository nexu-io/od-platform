import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pack } from "./lib/packed-fixture.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const name = "@opendesignai/desktop-host";
const dir = resolve(import.meta.dirname, "../packages/desktop-host");
using work = tempDirectory("od-desktop-host-");
const cwd = work.path;
const tarball = pack({ name, dir, files: ["dist/index.js", "dist/index.d.ts", "LICENSE"] }, cwd);
writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true }));
execFileSync(
  "npm",
  ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + tarball],
  { cwd },
);

const installed = join(cwd, "node_modules", name);
assert.equal(realpathSync(installed), join(realpathSync(cwd), "node_modules", name));
const read = (path: string) => readFileSync(join(installed, path), "utf8");
const manifest = JSON.parse(read("package.json"));
assert.equal(manifest.private, true);
assert.equal(manifest.publishConfig, undefined);
assert.equal(manifest.types, "./dist/index.d.ts");
assert.equal(manifest.main, "./dist/index.js");
assert.equal(
  read("dist/index.d.ts").trim(),
  readFileSync(join(dir, "api/index.api.d.ts"), "utf8").trim(),
);
assert.equal(read("dist/index.js").trim(), "");

for (const [extension, expression] of [
  ["mts", "await import"],
  ["cts", "require"],
] as const) {
  const source = "consumer." + extension;
  writeFileSync(
    join(cwd, source),
    `import type { DesktopHostV1, Distribution, HostRuntimeInfo } from "${name}";
export function info(host: DesktopHostV1, config: Distribution): [Promise<HostRuntimeInfo>, string] {
  return [host.info(), config.identity.appId];
}`,
  );
  execFileSync(
    process.execPath,
    [
      "--eval",
      `const api = ${expression}("${name}"); if (Object.keys(api).length) throw Error("Unexpected runtime exports");`,
    ],
    { cwd },
  );
}
execFileSync(
  resolve("node_modules/.bin/tsc"),
  [
    "--ignoreConfig",
    "--module",
    "NodeNext",
    "--strict",
    "--noEmit",
    "consumer.mts",
    "consumer.cts",
  ],
  { cwd, stdio: "inherit" },
);
