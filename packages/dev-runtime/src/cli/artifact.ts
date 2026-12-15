import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { parseSync, Visitor } from "oxc-parser";
import init, { transform, type Selector } from "lightningcss-wasm";
import { sharedSpecifiers } from "../../../../registry/motion-delivery.ts";
import { scanCss } from "@opendesignai/contracts/testing";

export class Findings {
  readonly errors = new Set<string>();

  collect<T>(check: () => T) {
    try {
      return check();
    } catch (error) {
      this.errors.add(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }

  assertValid() {
    if (this.errors.size) throw new Error([...this.errors].join("\n"));
  }
}

const code = /\.[cm]?[jt]sx?$/i;
const emittedCode = /\.[cm]?js$/i;
const style = /\.css$/i;
export const publicPlatform = new Set([
  "@opendesignai/contracts",
  "@opendesignai/contracts/package.json",
  "@opendesignai/contracts/schema/product-manifest.v1.json",
  "@opendesignai/shell-sdk",
  "@opendesignai/shell-sdk/react",
]);

export function inside(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export function checkedDirectory(root: string, name: "dist" | "src", findings: Findings) {
  return findings.collect(() => {
    const dir = realpathSync(resolve(root, name));
    if (dir === root || !inside(root, dir) || !statSync(dir).isDirectory())
      throw new Error(`${name} must resolve to a directory inside the package`);
    return dir;
  });
}

function files(root: string, findings: Findings) {
  const pending = [root];
  const result: string[] = [];
  for (const dir of pending) {
    const entries = findings.collect(() => readdirSync(dir, { withFileTypes: true }));
    for (const entry of entries ?? []) {
      const file = resolve(dir, entry.name);
      if (entry.isSymbolicLink()) {
        findings.errors.add(
          `symlinks are not allowed in checked trees: ${relative(dirname(root), file)}`,
        );
      } else if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile()) result.push(file);
    }
  }
  return result.toSorted();
}

const fileLimit = 16 * 1024 * 1024;
const treeLimit = 64 * 1024 * 1024;

function treeReader(root: string, findings: Findings) {
  let total = 0;
  return (file: string) =>
    findings.collect(() => {
      const { size } = statSync(file);
      if (size > fileLimit)
        throw new Error(`raw file exceeds ${fileLimit} bytes: ${relative(root, file)}`);
      total += size;
      if (total > treeLimit) throw new Error(`raw tree exceeds ${treeLimit} bytes in ${root}`);
      return readFileSync(file);
    });
}

interface Edges {
  eager: string[];
  all: string[];
}

function boundary(
  root: string,
  file: string,
  source: string,
  findings: Findings,
  mode: "source" | "test" | "artifact",
) {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`cannot parse ${relative(root, file)}`);
  const imports: { specifier: string; eager: boolean }[] = [];
  let depth = 0;
  function enter() {
    depth++;
  }
  function exit() {
    depth--;
  }
  new Visitor({
    FunctionDeclaration: enter,
    "FunctionDeclaration:exit": exit,
    FunctionExpression: enter,
    "FunctionExpression:exit": exit,
    ArrowFunctionExpression: enter,
    "ArrowFunctionExpression:exit": exit,
    ImportDeclaration(node) {
      imports.push({ specifier: node.source.value, eager: true });
    },
    ExportNamedDeclaration(node) {
      if (node.source) imports.push({ specifier: node.source.value, eager: true });
    },
    ExportAllDeclaration(node) {
      imports.push({ specifier: node.source.value, eager: true });
    },
    ImportExpression(node) {
      if (node.source.type !== "Literal" || typeof node.source.value !== "string")
        findings.errors.add("computed imports cannot be checked");
      else imports.push({ specifier: node.source.value, eager: depth === 0 });
    },
    CallExpression(node) {
      if (node.callee.type === "Identifier" && node.callee.name === "require")
        findings.errors.add("use ESM imports in product modules");
    },
  }).visit(program);
  const edges: Edges = { eager: [], all: [] };
  for (const { specifier, eager } of imports) {
    const target = resolve(dirname(file), specifier);
    if (
      mode === "artifact" &&
      !specifier.startsWith(".") &&
      !(sharedSpecifiers as readonly string[]).includes(specifier)
    )
      findings.errors.add(
        `artifact imports must be bundled or shared host packages in ${relative(root, file)}`,
      );
    if (mode === "artifact" && specifier.startsWith(".")) {
      if (!inside(root, target) || (!emittedCode.test(target) && !style.test(target))) {
        findings.errors.add(
          `artifact import must resolve to a file inside dist with a supported extension: ${specifier} in ${relative(root, file)}`,
        );
        continue;
      }
      edges.all.push(target);
      if (eager) edges.eager.push(target);
    }
    if (mode === "test" && specifier === "@opendesignai/contracts/testing") continue;
    if (
      specifier.startsWith(".")
        ? !inside(root, target) || relative(root, target).split(sep).includes("node_modules")
        : isAbsolute(specifier) ||
          specifier.startsWith("file:") ||
          (specifier.startsWith("@opendesignai/") && !publicPlatform.has(specifier))
    )
      findings.errors.add(`layer boundary violation in ${relative(root, file)}`);
  }
  return edges;
}

export function checkSource(root: string, findings: Findings) {
  const base = realpathSync(root);
  const src = checkedDirectory(base, "src", findings);
  if (!src) return;
  const read = treeReader(src, findings);
  for (const file of files(src, findings)) {
    if (!code.test(file)) continue;
    const bytes = read(file);
    if (bytes)
      findings.collect(() =>
        boundary(
          base,
          file,
          bytes.toString(),
          findings,
          /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) ? "test" : "source",
        ),
      );
  }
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
  return first.some((part) =>
    part.type === "pseudo-class" && part.kind === "where"
      ? part.selectors.length > 0 && part.selectors.every((branch) => anchored(branch, product))
      : part.type === "attribute" &&
        part.name === "data-od-product" &&
        !part.namespace &&
        part.operation?.operator === "equal" &&
        part.operation.value === product &&
        part.operation.caseSensitivity !== "ascii-case-insensitive",
  );
}

function checkCss(file: string, bytes: Buffer, product: string, findings: Findings) {
  const result = transform({
    filename: file,
    code: bytes,
    errorRecovery: false,
    visitor: {
      Rule: {
        style({ value }) {
          if (!value.selectors.every((selector) => anchored(selector, product)))
            findings.errors.add(`CSS must be anchored to its own product root in ${file}`);
        },
      },
    },
  });
  const scan = scanCss(bytes.toString(), product);
  for (const reason of [
    ...result.warnings.map(({ message }) => message),
    ...scan.warnings,
    ...scan.findings,
  ])
    findings.errors.add(`unscoped or invalid artifact CSS in ${file}: ${reason}`);
}

function reachable(graph: Map<string, Edges>, starts: string[], kind: keyof Edges) {
  const result = new Set(starts);
  for (const file of result) {
    for (const target of graph.get(file)?.[kind] ?? []) result.add(target);
  }
  return result;
}

const totalBudget = 2_000_000;

export async function checkArtifact(
  root: string,
  entries: string[],
  budget: number,
  product: string,
  findings: Findings,
) {
  const dist = checkedDirectory(realpathSync(root), "dist", findings);
  const graph = new Map<string, Edges>();
  const sizes = new Map<string, number>();
  const starts: string[] = [];
  const hashes: Record<string, string> = Object.create(null) as Record<string, string>;
  let totalGzipBytes = 0;
  if (dist) {
    await init();
    const read = treeReader(dist, findings);
    for (const entry of entries) {
      const file = findings.collect(() => realpathSync(entry));
      if (!file) continue;
      if (!inside(dist, file) || !emittedCode.test(file)) {
        findings.errors.add(
          `mount and preload exports must resolve to JavaScript within dist: ${entry}`,
        );
        continue;
      }
      starts.push(file);
    }
    for (const file of files(dist, findings)) {
      if (extname(file).toLowerCase() === ".map") continue;
      const bytes = read(file);
      if (!bytes) continue;
      const name = relative(dist, file).split(sep).join("/");
      if (code.test(file)) {
        const edges = findings.collect(() =>
          boundary(dist, file, bytes.toString(), findings, "artifact"),
        );
        if (edges) graph.set(file, edges);
      }
      if (style.test(file)) findings.collect(() => checkCss(name, bytes, product, findings));
      const gzip = gzipSync(bytes, { level: 9 }).length;
      sizes.set(file, gzip);
      totalGzipBytes += gzip;
      hashes[name] = createHash("sha256").update(bytes).digest("hex");
    }
    for (const [file, edges] of graph) {
      for (const target of edges.all) {
        if (!sizes.has(target))
          findings.errors.add(
            `artifact import must resolve to a file inside dist: ${relative(dist, target)} in ${relative(dist, file)}`,
          );
      }
    }
  }
  const firstLoad = reachable(graph, starts, "eager");
  const all = reachable(graph, starts, "all");
  // Library builds can emit standalone CSS without an import from any reachable module.
  for (const file of sizes.keys()) if (style.test(file) && !all.has(file)) firstLoad.add(file);
  let gzipBytes = 0;
  for (const file of firstLoad) {
    const size = sizes.get(file);
    if (size === undefined) findings.errors.add(`missing first-load asset in dist: ${file}`);
    else gzipBytes += size;
  }
  if (gzipBytes > budget)
    findings.errors.add(`artifact budget: ${gzipBytes} gzip bytes exceeds ${budget}`);
  if (totalGzipBytes > totalBudget)
    findings.errors.add(`dist budget: ${totalGzipBytes} gzip bytes exceeds ${totalBudget}`);
  return {
    gzipBytes,
    budget,
    totalGzipBytes,
    totalBudget,
    files: hashes,
    scope: "entry, preloads, static imports and CSS",
  };
}
