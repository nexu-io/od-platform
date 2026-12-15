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

const code = /\.[cm]?[jt]sx?$/;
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
  findings: Findings,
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
  const eager = imports.length;
  new Visitor({
    ImportExpression(node) {
      if (node.source.type !== "Literal" || typeof node.source.value !== "string")
        findings.errors.add("computed imports cannot be checked");
      else imports.push(node.source.value);
    },
    CallExpression(node) {
      if (node.callee.type === "Identifier" && node.callee.name === "require")
        findings.errors.add("use ESM imports in product modules");
    },
  }).visit(program);
  for (const specifier of imports) {
    const target = resolve(dirname(file), specifier);
    if (
      mode === "artifact" &&
      !specifier.startsWith(".") &&
      !(sharedSpecifiers as readonly string[]).includes(specifier)
    )
      findings.errors.add(
        `artifact imports must be bundled or shared host packages in ${relative(root, file)}`,
      );
    if (
      mode === "artifact" &&
      specifier.startsWith(".") &&
      (!inside(root, target) || !statSync(target, { throwIfNoEntry: false })?.isFile())
    )
      findings.errors.add(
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
      findings.errors.add(`layer boundary violation in ${relative(root, file)}`);
  }
  const local = (names: string[]) =>
    names.filter((name) => name.startsWith(".")).map((name) => resolve(dirname(file), name));
  return { eager: local(imports.slice(0, eager)), all: local(imports) };
}

export function checkSource(root: string, findings: Findings) {
  for (const file of files(resolve(root, "src"))) {
    if (code.test(file))
      findings.collect(() =>
        boundary(
          root,
          file,
          readFileSync(file, "utf8"),
          findings,
          /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ? "test" : "source",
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

const totalBudget = 2_000_000;

export async function checkArtifact(
  root: string,
  entries: string[],
  budget: number,
  product: string,
  findings: Findings,
) {
  const dist = realpathSync(resolve(root, "dist"));
  await init();
  const graph = new Map<string, string[]>();
  const assets = new Set<string>();
  const firstLoad = new Set(entries);
  const styles = new Set<string>();
  const referenced = new Set<string>();
  let totalGzipBytes = 0;
  const hashes: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const file of files(dist)) {
    if (extname(file) === ".map") continue;
    const bytes = readFileSync(file);
    const name = relative(dist, file).split(sep).join("/");
    if (code.test(file)) {
      const imports = findings.collect(() =>
        boundary(dist, file, bytes.toString(), findings, "artifact"),
      );
      if (imports) {
        graph.set(file, imports.eager);
        for (const dependency of imports.all) referenced.add(dependency);
      }
    }
    if (extname(file) === ".css") {
      findings.collect(() => checkCss(name, bytes, product, findings));
      styles.add(file);
    }
    totalGzipBytes += gzipSync(bytes).length;
    hashes[name] = createHash("sha256").update(bytes).digest("hex");
    assets.add(file);
  }
  // Vite library mode can emit a standalone stylesheet without an import edge.
  for (const file of styles) if (!referenced.has(file)) firstLoad.add(file);
  let gzipBytes = 0;
  for (const file of firstLoad) {
    if (!assets.has(file)) {
      findings.errors.add(`missing first-load asset in dist: ${relative(dist, file)}`);
      continue;
    }
    gzipBytes += gzipSync(readFileSync(file), { level: 9 }).length;
    for (const dependency of graph.get(file) ?? []) firstLoad.add(dependency);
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
