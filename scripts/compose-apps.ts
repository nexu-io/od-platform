import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkPackage } from "../packages/dev-runtime/src/cli/check-package.ts";
import { Findings } from "../packages/dev-runtime/src/cli/artifact.ts";
import { registrationDraft } from "../packages/dev-runtime/src/cli/register.ts";
import {
  readJson,
  readManifest,
  readRegistration,
  matchRegistration,
} from "../packages/dev-runtime/src/cli/product.ts";
import { parseRegistry } from "../apps/gateway/src/registry.ts";
import { compositionEnv } from "./lib/env.ts";
import { pnpm } from "./lib/pnpm.ts";
import { tempDirectory } from "./lib/temp-directory.ts";
import { assertPublicTree } from "./lib/public-tree.ts";

const root = resolve(import.meta.dirname, "..");

const { values } = parseArgs({
  options: {
    "app-root": { type: "string", default: root },
    tarballs: { type: "string", default: join(root, ".compose/app-pins") },
    "out-dir": { type: "string", default: join(root, ".compose/apps-dist") },
    "registry-out": { type: "string", default: join(root, ".compose/apps-registry.json") },
    "symbols-dir": { type: "string" },
  },
});
const appRoot = resolve(values["app-root"]);
const { generated } = registrationDraft(appRoot);
if (!generated) throw new Error("missing generated products");
const products = generated.localComposition;
if (!products.length) throw new Error("no enabled local products");
const out = resolve(values["out-dir"]);
mkdirSync(join(resolve(values["registry-out"]), ".."), { recursive: true });
const registry = parseRegistry(
  JSON.stringify({ ...generated.registries.local, home: "/" + products[0]?.name }),
);

using staging = tempDirectory("od-local-apps-");
const composition = join(staging.path, "composition.json");
const dependencies: Record<string, string> = {};
const shared = Object.fromEntries(
  ["contracts", "shell-sdk"].map((name) => [
    `@opendesignai/${name}`,
    (readJson(join(root, "packages", name, "package.json")) as { version: string }).version,
  ]),
);
for (const { name, pin, delivery } of products) {
  if (delivery !== "bundled") throw new Error("local composition only supports bundled delivery");
  const path = resolve(values.tarballs, name + ".tgz");
  if (!existsSync(path)) throw new Error(`missing pinned tarball for ${name}`);
  const actual = "sha512-" + createHash("sha512").update(readFileSync(path)).digest("base64");
  if (actual !== pin.integrity) throw new Error(`pin integrity mismatch for ${name}`);
  dependencies[pin.package] = "file:" + path;
}
writeFileSync(
  join(staging.path, "package.json"),
  JSON.stringify({
    name: "local-app-composition",
    private: true,
    dependencies,
  }),
);
writeFileSync(
  join(staging.path, "pnpm-workspace.yaml"),
  [
    "minimumReleaseAgeStrict: true",
    "trustPolicy: no-downgrade",
    "blockExoticSubdeps: true",
    "strictDepBuilds: true",
    "overrides:",
    ...["contracts", "shell-sdk"].map(
      (name) => `  "@opendesignai/${name}": "link:${join(root, "packages", name)}"`,
    ),
    "",
  ].join("\n"),
);
pnpm(["install", "--ignore-scripts", "--prefer-offline", "--no-frozen-lockfile"], staging.path);
writeFileSync(composition, JSON.stringify({ products: Object.keys(dependencies) }));
const require = createRequire(composition);
const failures: string[] = [];
for (const { name, pin } of products) {
  try {
    const manifestPath = require.resolve(pin.package + "/open-design.json");
    const manifest = readManifest(manifestPath);
    const product = readRegistration(join(appRoot, "products", name, "product.json"));
    const findings = new Findings();
    findings.collect(() => matchRegistration(manifest, product));
    const packageDir = join(staging.path, "node_modules", pin.package);
    const { artifact } = await checkPackage(
      packageDir,
      manifestPath,
      manifest,
      product,
      shared,
      findings,
    );
    console.log(
      `${name}: first load ${artifact.gzipBytes} / ${artifact.budget}, dist ${artifact.totalGzipBytes} / ${artifact.totalBudget} gzip bytes`,
    );
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failures.length) throw new Error(failures.join("\n"));
pnpm(
  ["--filter", "@opendesignai/shell", "build", "--outDir", out, "--emptyOutDir"],
  root,
  "inherit",
  compositionEnv(composition, undefined, values["symbols-dir"]),
);
assertPublicTree(out);
writeFileSync(resolve(values["registry-out"]), JSON.stringify(registry, null, 2) + "\n");
