#!/usr/bin/env node
// Proves the published packages work in a repository without od-platform source: the
// contract tests, the shell SDK and its React entry.
//
// 1. Packs @opendesignai/contracts and @opendesignai/shell-sdk with `pnpm pack` (run
//    `pnpm build` first).
// 2. Copies packages/contracts/smoke/external-product to a fresh directory outside the
//    workspace and installs the tarballs there, plus react, react-dom, vitest and happy-dom
//    from the registry at the versions pinned in the workspace catalog. No workspace links;
//    an override points the SDK's dependency on the contracts at the packed tarball too.
// 3. Runs that project's tests.
// 4. Type-checks its TypeScript consumer (types/consumer.ts) against the packed declarations
//    with the catalog's TypeScript, strict and without skipLibCheck, under bundler resolution
//    and under Node's (nodenext): the published `.d.ts` files of every entry must resolve and
//    type-check in a product.
//
// Set OD_KEEP_SMOKE=1 to keep the temporary directory. It is kept on failure too.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { keepSmoke } from "./lib/env.ts";
import { pack, readCatalog, type PackageToPack } from "./lib/packed-fixture.ts";
import { pnpm } from "./lib/pnpm.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const root = resolve(import.meta.dirname, "..");
const contracts = join(root, "packages/contracts");
const fixture = join(contracts, "smoke/external-product");

/** Packages to pack, with the files their tarball must contain. */
const PACKAGES: PackageToPack[] = [
  {
    name: "@opendesignai/contracts",
    dir: contracts,
    files: [
      "dist/index.js",
      "dist/index.d.ts",
      "dist/testing.js",
      "dist/testing.d.ts",
      "schema/product-manifest.v1.json",
    ],
  },
  {
    name: "@opendesignai/shell-sdk",
    dir: join(root, "packages/shell-sdk"),
    files: ["dist/index.js", "dist/index.d.ts", "dist/react.js", "dist/react.d.ts"],
  },
];
using smoke = smokeDirectory();
checkPack(smoke.path);
smoke.complete();
console.log(
  "\nContract and SDK tests pass and the declarations type-check outside the workspace, against the packed tarballs.",
);

function smokeDirectory() {
  const temporary = tempDirectory("od-contract-smoke-");
  const path = realpathSync(temporary.path);
  if (!relative(root, path).startsWith(".."))
    fail(`temporary directory ${path} is inside the workspace`);
  let complete = false;
  return {
    path,
    complete() {
      complete = true;
    },
    [Symbol.dispose]() {
      if (complete && !keepSmoke) temporary.remove();
      else console.error(`Kept ${path}`);
    },
  };
}

function checkPack(work: string) {
  const tarballs = join(work, "tarballs");
  mkdirSync(tarballs);
  /** Package name → `file:` spec of its tarball, relative to the product directory. */
  const specs: Record<string, string> = {};
  for (const pkg of PACKAGES) specs[pkg.name] = `file:../tarballs/${pack(pkg, tarballs)}`;

  step(`create an external product in ${work}`);
  const product = join(work, "product");
  cpSync(fixture, product, { recursive: true });
  const catalog = readCatalog([
    "vitest",
    "happy-dom",
    "react",
    "react-dom",
    "typescript",
    "@types/react",
  ]);
  writeFileSync(
    join(product, "package.json"),
    `${JSON.stringify(
      {
        name: "acme-product",
        private: true,
        type: "module",
        scripts: { test: "vitest run" },
        dependencies: { ...specs, react: catalog.react, "react-dom": catalog["react-dom"] },
        devDependencies: {
          "@types/react": catalog["@types/react"],
          "happy-dom": catalog["happy-dom"],
          typescript: catalog.typescript,
          vitest: catalog.vitest,
        },
      },
      null,
      2,
    )}\n`,
  );
  // The SDK's tarball depends on @opendesignai/contracts at its version, which the registry may
  // not have yet: resolve it to the packed tarball as well.
  writeFileSync(
    join(product, "pnpm-workspace.yaml"),
    `overrides:\n  "@opendesignai/contracts": "${specs["@opendesignai/contracts"]}"\n`,
  );

  step("install the tarballs, React, the test tools and TypeScript");
  pnpm(["install", "--prefer-offline", "--no-frozen-lockfile"], product);
  const sdk = realpathSync(join(product, "node_modules/@opendesignai/shell-sdk"));
  const installed = {
    "@opendesignai/contracts": realpathSync(join(product, "node_modules/@opendesignai/contracts")),
    "@opendesignai/shell-sdk": sdk,
    // pnpm links a package's dependencies next to it: the copy the SDK imports.
    "@opendesignai/contracts, as the SDK resolves it": realpathSync(join(sdk, "../contracts")),
  };
  for (const [name, path] of Object.entries(installed)) {
    if (!relative(root, path).startsWith(".."))
      fail(`${name} resolved into the workspace: ${path}`);
    console.log(`${name} installed at ${path}`);
  }

  step("run the contract and SDK tests");
  execFileSync(join(product, "node_modules/.bin/vitest"), ["run"], {
    cwd: product,
    stdio: "inherit",
  });

  const tsc = join(product, "node_modules/.bin/tsc");
  for (const resolution of ["bundler", "nodenext"]) {
    step(`type-check types/consumer.ts against the packed declarations (${resolution})`);
    const options =
      resolution === "bundler" ? [] : ["--module", "nodenext", "--moduleResolution", "nodenext"];
    execFileSync(tsc, ["--version"], { cwd: product, stdio: "inherit" });
    execFileSync(tsc, ["-p", "tsconfig.json", ...options], { cwd: product, stdio: "inherit" });
  }
}

function step(message: string) {
  console.log(`\n▶ ${message}`);
}

function fail(message: string): never {
  throw new Error(message.split(sep).join("/"));
}
