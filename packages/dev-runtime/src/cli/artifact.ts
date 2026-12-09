import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { satisfies } from "semver";
import { parseSync, Visitor } from "oxc-parser";
import init, { transform, type Selector } from "lightningcss-wasm";
import type { ProductManifest } from "@opendesignai/contracts";
import { sharedSpecifiers } from "../../../../registry/motion-delivery.ts";
import { findGlobalSelectors } from "@opendesignai/contracts/testing";

const code = /\.[cm]?[jt]sx?$/;
const publicPlatform = new Set([
  "@opendesignai/contracts",
  "@opendesignai/contracts/package.json",
  "@opendesignai/contracts/schema/product-manifest.v1.json",
  "@opendesignai/shell-sdk",
  "@opendesignai/shell-sdk/react",
]);

function inside(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

function files(root: string): string[] {
  return readdirSync(root, { withFileTypes: true, recursive: true })
    .flatMap((entry) => {
      if (entry.isSymbolicLink()) throw new Error("symlinks are not allowed in checked trees");
      return entry.isFile() ? [resolve(entry.parentPath, entry.name)] : [];
    })
    .toSorted();
}

function boundary(
  root: string,
  file: string,
  source: string,
  mode: "source" | "test" | "artifact",
) {
  const { program, module, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`cannot parse ${relative(root, file)}`);
  const imports = [
    ...module.staticImports.map((item) => item.moduleRequest.value),
    ...module.staticExports.flatMap((item) =>
      item.entries.flatMap((entry) => (entry.moduleRequest ? [entry.moduleRequest.value] : [])),
    ),
  ];
  new Visitor({
    ImportExpression(node) {
      if (node.source.type !== "Literal" || typeof node.source.value !== "string")
        throw new Error("computed imports cannot be checked");
      imports.push(node.source.value);
    },
    CallExpression(node) {
      if (node.callee.type === "Identifier" && node.callee.name === "require")
        throw new Error("use ESM imports in product modules");
    },
  }).visit(program);
  for (const specifier of imports) {
    const target = resolve(dirname(file), specifier);
    if (
      mode === "artifact" &&
      !specifier.startsWith(".") &&
      !(sharedSpecifiers as readonly string[]).includes(specifier)
    )
      throw new Error(
        `artifact imports must be bundled or shared host packages in ${relative(root, file)}`,
      );
    if (
      mode === "artifact" &&
      specifier.startsWith(".") &&
      (!inside(root, target) || !statSync(target, { throwIfNoEntry: false })?.isFile())
    )
      throw new Error(
        `artifact import must resolve to a file inside dist in ${relative(root, file)}`,
      );
    if (mode === "test" && specifier === "@opendesignai/contracts/testing") continue;
    if (
      specifier.startsWith(".")
        ? !inside(root, target) || relative(root, target).split(sep).includes("node_modules")
        : isAbsolute(specifier) ||
          specifier.startsWith("file:") ||
          (specifier.startsWith("@opendesignai/") && !publicPlatform.has(specifier))
    )
      throw new Error(`layer boundary violation in ${relative(root, file)}`);
  }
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

export function checkSharedRanges(pkg: Dependencies, shared: Record<string, string>) {
  for (const [name, range] of dependencyEntries(pkg)) {
    const version = shared[name];
    if (version && !satisfies(version, range))
      throw new Error(`shared package range mismatch: ${name}`);
  }
}

export function checkPackageDependencies(pkg: Dependencies) {
  for (const [name, version] of dependencyEntries(pkg)) {
    if (
      (name.startsWith("@opendesignai/") && !publicPlatform.has(name)) ||
      /^(?:file:|link:|workspace:|npm:)/.test(version)
    )
      throw new Error("layer boundary: non-public or local runtime dependency");
  }
}

export function checkSource(root: string) {
  for (const file of files(resolve(root, "src"))) {
    if (code.test(file))
      boundary(
        root,
        file,
        readFileSync(file, "utf8"),
        /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ? "test" : "source",
      );
  }
}

export function checkExports(
  root: string,
  manifestPath: string,
  manifest: ProductManifest,
  pkg: { name?: string; version?: string; exports?: Record<string, string> },
) {
  if (!pkg.name || pkg.version !== manifest.version)
    throw new Error("package name and version must match the registration and manifest");
  const exportedManifest = pkg.exports?.["./open-design.json"];
  if (
    typeof exportedManifest !== "string" ||
    !exportedManifest.startsWith("./") ||
    realpathSync(resolve(root, exportedManifest)) !== realpathSync(manifestPath)
  )
    throw new Error("package must export the checked ./open-design.json");
  const app = manifest.od.app;
  if (!app) throw new Error("manifest has no mount entry");
  const dist = realpathSync(resolve(root, "dist"));
  const resolveExpose = (expose: string) => {
    const target = pkg.exports?.[expose];
    if (typeof target !== "string" || !target.startsWith("./dist/"))
      throw new Error(`package must export ${expose} within dist`);
    const file = realpathSync(resolve(root, target));
    if (!inside(dist, file) || !statSync(file).isFile())
      throw new Error(`package export ${expose} must resolve within dist`);
    return file;
  };
  for (const preload of app.preload ?? []) resolveExpose(preload);
  return resolveExpose(app.mount.expose);
}

function anchored(selector: Selector, product: string): boolean {
  const firstCombinator = selector.findIndex((part) => part.type === "combinator");
  const first = firstCombinator === -1 ? selector : selector.slice(0, firstCombinator);
  const relation = selector[firstCombinator];
  if (
    relation?.type === "combinator" &&
    !["child", "descendant", "pseudo-element"].includes(relation.value)
  )
    return false;
  return first.some(
    (part) =>
      part.type === "attribute" &&
      part.name === "data-od-product" &&
      !part.namespace &&
      part.operation?.operator === "equal" &&
      part.operation.value === product &&
      part.operation.caseSensitivity !== "ascii-case-insensitive",
  );
}

export async function checkArtifact(root: string, entry: string, budget: number, product: string) {
  const dist = realpathSync(resolve(root, "dist"));
  if (!inside(dist, realpathSync(entry))) throw new Error("mount export must resolve within dist");
  await init();
  let gzipBytes = 0;
  const hashes: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const file of files(dist)) {
    const bytes = readFileSync(file);
    if (code.test(file)) boundary(dist, file, bytes.toString(), "artifact");
    if (extname(file) === ".css") {
      const result = transform({
        filename: file,
        code: bytes,
        errorRecovery: false,
        visitor: {
          Rule: {
            style({ value }) {
              if (!value.selectors.every((selector) => anchored(selector, product)))
                throw new Error("CSS must be anchored to its own product root");
            },
          },
        },
      });
      const selectors = findGlobalSelectors(bytes.toString());
      if (result.warnings.length || selectors.length)
        throw new Error(`unscoped or invalid artifact CSS in ${relative(dist, file)}`);
    }
    if (extname(file) !== ".map") {
      gzipBytes += gzipSync(bytes).length;
      hashes[relative(dist, file).split(sep).join("/")] = createHash("sha256")
        .update(bytes)
        .digest("hex");
    }
  }
  if (gzipBytes > budget)
    throw new Error(`artifact budget: ${gzipBytes} gzip bytes exceeds ${budget}`);
  return {
    gzipBytes,
    budget,
    files: hashes,
    scope: "all emitted non-map files (conservative first-load upper bound)",
  };
}
