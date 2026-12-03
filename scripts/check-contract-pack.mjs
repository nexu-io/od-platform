#!/usr/bin/env node
// Proves the contract tests run in a repository without od-platform source.
//
// 1. Packs @open-design/contracts with `pnpm pack` (run `pnpm build` first).
// 2. Copies packages/contracts/smoke/external-product to a fresh directory outside the
//    workspace and installs the tarball there, plus vitest and happy-dom from the registry
//    at the versions pinned in the workspace catalog. No workspace links.
// 3. Runs that project's contract tests.
//
// Set OD_KEEP_SMOKE=1 to keep the temporary directory. It is kept on failure too.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

const root = resolve(import.meta.dirname, "..");
const contracts = join(root, "packages/contracts");
const fixture = join(contracts, "smoke/external-product");
const work = realpathSync(mkdtempSync(join(tmpdir(), "od-contract-smoke-")));
if (!relative(root, work).startsWith(".."))
  fail(`temporary directory ${work} is inside the workspace`);

let ok = false;
try {
  if (!existsSync(join(contracts, "dist/index.js")))
    fail("packages/contracts is not built; run `pnpm build`");

  step("pack @open-design/contracts");
  const tarballs = join(work, "tarballs");
  mkdirSync(tarballs);
  pnpm(["pack", "--pack-destination", tarballs], contracts);
  const [tarball] = readdirSync(tarballs).filter((file) => file.endsWith(".tgz"));
  if (!tarball) fail("pnpm pack produced no tarball");
  const contents = execFileSync("tar", ["-tzf", join(tarballs, tarball)], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .toSorted();
  console.log(`${tarball}:\n${contents.map((file) => `  ${file}`).join("\n")}`);
  for (const required of [
    "package/dist/index.js",
    "package/dist/testing.js",
    "package/schema/product-manifest.v1.json",
  ]) {
    if (!contents.includes(required)) fail(`tarball is missing ${required}`);
  }
  if (contents.some((file) => file.startsWith("package/src/")))
    fail("tarball contains source files");

  step(`create an external product in ${work}`);
  const product = join(work, "product");
  cpSync(fixture, product, { recursive: true });
  const catalog = readCatalog();
  writeFileSync(
    join(product, "package.json"),
    `${JSON.stringify(
      {
        name: "acme-product",
        private: true,
        type: "module",
        scripts: { test: "vitest run" },
        dependencies: { "@open-design/contracts": `file:../tarballs/${tarball}` },
        devDependencies: { "happy-dom": catalog["happy-dom"], vitest: catalog.vitest },
      },
      null,
      2,
    )}\n`,
  );

  step("install the tarball and test tools");
  pnpm(["install", "--prefer-offline", "--no-frozen-lockfile"], product);
  const installed = realpathSync(join(product, "node_modules/@open-design/contracts"));
  if (!relative(root, installed).startsWith("..")) {
    fail(`@open-design/contracts resolved into the workspace: ${installed}`);
  }
  console.log(`@open-design/contracts installed at ${installed}`);

  step("run the contract tests");
  execFileSync(join(product, "node_modules/.bin/vitest"), ["run"], {
    cwd: product,
    stdio: "inherit",
  });
  ok = true;
  console.log("\nContract tests pass outside the workspace, against the packed tarball.");
} finally {
  if (ok && process.env.OD_KEEP_SMOKE !== "1") rmSync(work, { recursive: true, force: true });
  else console.error(`Kept ${work}`);
}

function pnpm(args, cwd) {
  const exec = process.env.npm_execpath;
  const [command, prefix] =
    exec && /pnpm/.test(exec)
      ? /\.[cm]?js$/.test(exec)
        ? [process.execPath, [exec]]
        : [exec, []]
      : ["pnpm", []];
  execFileSync(command, [...prefix, ...args], { cwd, stdio: "inherit" });
}

/** Exact versions from the `catalog:` block of pnpm-workspace.yaml. */
function readCatalog() {
  const catalog = {};
  let inside = false;
  for (const line of readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").split("\n")) {
    if (/^catalog:\s*$/.test(line)) inside = true;
    else if (/^\S/.test(line)) inside = false;
    const match = inside ? /^\s+"?([^":#\s]+)"?:\s*([^\s#]+)/.exec(line) : null;
    if (match?.[1] && match[2]) catalog[match[1]] = match[2];
  }
  for (const name of ["vitest", "happy-dom"]) {
    if (!catalog[name]) fail(`no ${name} version in the pnpm-workspace.yaml catalog`);
  }
  return catalog;
}

function step(message) {
  console.log(`\n▶ ${message}`);
}

function fail(message) {
  throw new Error(message.split(sep).join("/"));
}
