import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { satisfies } from "semver";
import type { ProductManifest } from "@opendesignai/contracts";
import {
  checkArtifact,
  checkedDirectory,
  type Findings,
  inside,
  publicPlatform,
} from "./artifact.ts";
import { readJson, type Registration } from "./product.ts";

export function platformVersions(root: string) {
  return Object.fromEntries(
    ["contracts", "shell-sdk"].map((name) => {
      const { version } = readJson(resolve(root, "packages", name, "package.json")) as {
        version?: string;
      };
      if (!version) throw new Error(`missing platform version for ${name}`);
      return [`@opendesignai/${name}`, version];
    }),
  );
}

interface Dependencies {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function dependencyEntries(pkg: Dependencies) {
  return [pkg.dependencies, pkg.peerDependencies, pkg.optionalDependencies].flatMap((entry) =>
    Object.entries(entry ?? {}),
  );
}

function checkSharedRanges(pkg: Dependencies, shared: Record<string, string>, findings: Findings) {
  for (const [name, range] of dependencyEntries(pkg)) {
    const version = shared[name];
    if (version && !satisfies(version, range))
      findings.errors.add(`shared package range mismatch: ${name}`);
  }
}

function checkPackageDependencies(pkg: Dependencies, findings: Findings) {
  for (const [name, version] of dependencyEntries(pkg)) {
    if (
      (name.startsWith("@opendesignai/") && !publicPlatform.has(name)) ||
      /^(?:file:|link:|workspace:|npm:)/.test(version)
    )
      findings.errors.add(`layer boundary: non-public or local runtime dependency: ${name}`);
  }
}

function checkExports(
  root: string,
  manifestPath: string,
  manifest: ProductManifest,
  findings: Findings,
  pkg: { name?: string; version?: string; exports?: Record<string, string> },
) {
  if (!pkg.name || pkg.version !== manifest.version)
    findings.errors.add("package name and version must match the registration and manifest");
  const exportedManifest = pkg.exports?.["./open-design.json"];
  if (
    typeof exportedManifest !== "string" ||
    !exportedManifest.startsWith("./") ||
    findings.collect(() => realpathSync(resolve(root, exportedManifest))) !==
      realpathSync(manifestPath)
  )
    findings.errors.add("package must export the checked ./open-design.json");
  const app = manifest.od.app;
  if (!app) throw new Error("manifest has no mount entry");
  const dist = checkedDirectory(realpathSync(root), "dist", findings);
  const resolveExpose = (expose: string) => {
    const target = pkg.exports?.[expose];
    if (typeof target !== "string" || !target.startsWith("./dist/"))
      throw new Error(`package must export ${expose} within dist`);
    if (!dist) return undefined;
    const file = findings.collect(() => realpathSync(resolve(root, target)));
    if (!file || !inside(dist, file) || !statSync(file).isFile())
      throw new Error(`package export ${expose} must resolve within dist`);
    return file;
  };
  return {
    entry: findings.collect(() => resolveExpose(app.mount.expose)),
    preload: (app.preload ?? []).flatMap(
      (name) => findings.collect(() => resolveExpose(name)) ?? [],
    ),
  };
}

export async function checkPackage(
  root: string,
  manifestPath: string,
  manifest: ProductManifest,
  product: Registration | undefined,
  shared: Record<string, string>,
  findings: Findings,
  limit?: number,
) {
  const pkg = findings.collect(() => readJson(resolve(root, "package.json"))) as
    | undefined
    | (Dependencies & {
        name?: string;
        version?: string;
        exports?: Record<string, string>;
      });
  if (pkg) {
    if (product && product.pin.package !== pkg.name)
      findings.errors.add("pin.package must match package.json name");
    if (product && product.pin.version !== pkg.version)
      findings.errors.add("package pin mismatch for " + product.name);
    checkPackageDependencies(pkg, findings);
    checkSharedRanges(pkg, shared, findings);
  }
  const exports = pkg
    ? findings.collect(() => checkExports(root, manifestPath, manifest, findings, pkg))
    : undefined;
  const budget = Math.min(limit ?? Infinity, product?.smoke.firstLoadBudget.gzip ?? 102_400);
  const artifact = await checkArtifact(
    root,
    exports ? [...(exports.entry ? [exports.entry] : []), ...exports.preload] : [],
    budget,
    manifest.name,
    findings,
  );
  if (findings.errors.size)
    findings.errors.add(
      `${manifest.name}: first load ${artifact.gzipBytes}, dist ${artifact.totalGzipBytes} gzip bytes`,
    );
  findings.assertValid();
  if (!exports?.entry) throw new Error("missing mount export");
  return { entry: exports.entry, artifact };
}
