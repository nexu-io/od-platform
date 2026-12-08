import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import { parseSync, Visitor } from "oxc-parser";
import { isRecord } from "../../registry/motion-delivery.ts";

export const sourceIndexPath = "registry/contract-index.json";
export const sourceSchemaPath = "registry/contract-index.schema.json";

export function sha256(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function json(value: unknown) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function git(root: string, ...args: string[]) {
  return execFileSync("git", args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
}

export function repositoryCommit(root: string, ref: string) {
  return git(root, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)
    .toString()
    .trim();
}

export function repositoryFiles(root: string, ref?: string) {
  const commit = ref === undefined ? undefined : repositoryCommit(root, ref);
  const records = commit
    ? git(root, "ls-tree", "-r", "-z", commit).toString().split("\0").filter(Boolean)
    : [];
  const modes = new Map(
    records.map((record) => {
      const tab = record.indexOf("\t");
      return [record.slice(tab + 1), record.slice(0, 6)];
    }),
  );
  const listing = commit
    ? [...modes.keys()]
    : git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
        .toString()
        .split("\0")
        .filter(Boolean);
  const files = [...new Set(listing)].toSorted();
  return {
    files: commit
      ? files
      : files.filter((file) => lstatSync(join(root, file), { throwIfNoEntry: false })),
    read(file: string): Buffer {
      if (commit) {
        if (!/^100(?:644|755)$/.test(modes.get(file) ?? ""))
          throw new Error(`${file}: expected a regular Git file at ${commit}`);
        return git(root, "show", `${commit}:${file}`);
      }
      const path = join(root, file);
      if (!lstatSync(path).isFile()) throw new Error(`${file}: expected a regular file`);
      return readFileSync(path);
    },
  };
}

type RepositoryFiles = ReturnType<typeof repositoryFiles>;
type JsonRecord = Record<string, unknown>;

function object(value: unknown, file: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`${file}: expected an object`);
  return value;
}

function string(value: unknown, file: string) {
  if (typeof value !== "string" || !value) throw new Error(`${file}: expected a nonempty string`);
  return value;
}

function readJson(bytes: Buffer | string, path: string): unknown {
  try {
    return JSON.parse(bytes.toString()) as unknown;
  } catch (cause) {
    throw new Error(`${path}: invalid JSON`, { cause });
  }
}

function manifest(repo: RepositoryFiles, file: string) {
  const pkg = object(readJson(repo.read(file), file), file);
  if (pkg.private === true) return undefined;
  object(pkg.publishConfig, `${file}: publishConfig`);
  const name = string(pkg.name, `${file}: name`);
  return {
    file,
    directory: file.slice(0, -"/package.json".length),
    name,
    version: string(pkg.version, `${file}: version`),
    exports: object(pkg.exports, `${file}: exports`),
    dependencies: object(pkg.dependencies ?? {}, `${file}: dependencies`),
  };
}

function fingerprints(repo: RepositoryFiles, files: string[]) {
  return Object.fromEntries(files.map((file) => [file, sha256(repo.read(file))]));
}

function sourceImports(file: string, bytes: Buffer): string[] {
  if (/(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(file)) {
    const config = object(readJson(bytes, file), file);
    if (config.extends === undefined) return [];
    const extended = Array.isArray(config.extends) ? config.extends : [config.extends];
    return extended.map((value: unknown) => string(value, `${file}: extends`));
  }
  if (!/\.[cm]?[jt]sx?$/.test(file)) return [];
  const { program, module, errors } = parseSync(file, bytes.toString());
  if (errors.length) throw new Error(`${file}: cannot parse producer source`);
  const imports = [
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap((entry) =>
      entry.entries.flatMap((declaration) =>
        declaration.moduleRequest ? [declaration.moduleRequest.value] : [],
      ),
    ),
  ];
  if (module.dynamicImports.length) {
    new Visitor({
      ImportExpression(node) {
        if (node.source.type === "Literal" && typeof node.source.value === "string")
          imports.push(node.source.value);
        if (node.source.type === "TemplateLiteral" && node.source.expressions.length === 0) {
          const value = node.source.quasis[0]?.value.cooked;
          if (value) imports.push(value);
        }
      },
    }).visit(program);
  }
  return imports;
}

function sourceClosure(repo: RepositoryFiles, roots: string[]) {
  const available = new Set(repo.files);
  const sources = new Set(roots);
  for (const file of sources) {
    for (const specifier of sourceImports(file, repo.read(file))) {
      if (!specifier.startsWith(".")) continue;
      const target = posix.join(posix.dirname(file), specifier);
      if (!available.has(target))
        throw new Error(`${file}: unresolved producer input ${specifier} (${target})`);
      sources.add(target);
    }
  }
  return [...sources].toSorted();
}

function producerFiles(repo: RepositoryFiles, directory: string) {
  const files = repo.files.filter((file) => file.startsWith(`${directory}/`));
  const under = (prefix: string) =>
    files.filter((file) => file.startsWith(`${directory}/${prefix}/`));
  return {
    sources: fingerprints(
      repo,
      sourceClosure(
        repo,
        files.filter((file) => {
          const relative = file.slice(directory.length + 1);
          return (
            (/^(?:src|scripts)\//.test(relative) &&
              !/\.(?:test|fixture)\.[cm]?[jt]sx?$/.test(relative)) ||
            /^(?:package\.json|tsconfig\.json|tsdown\.config\.ts)$/.test(relative)
          );
        }),
      ),
    ),
    apiSnapshots: fingerprints(repo, under("api")),
    schemas: fingerprints(repo, under("schema")),
  };
}

export function buildSourceIndex(repo: RepositoryFiles) {
  const packages = repo.files
    .filter((file) => /^packages\/[^/]+\/package\.json$/.test(file))
    .map((file) => manifest(repo, file))
    .filter((pkg) => pkg !== undefined)
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const versions = new Map(packages.map((pkg) => [pkg.name, pkg.version]));
  if (!packages.length || versions.size !== packages.length)
    throw new Error("packages: missing or duplicate contract producers");
  const producers = Object.fromEntries(
    packages.map((pkg) => {
      const dependencies = Object.fromEntries(
        Object.entries(pkg.dependencies)
          .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .flatMap(([name, value]) => {
            const version = versions.get(name);
            const spec = string(value, `${pkg.file}: dependencies.${name}`);
            if (!version && spec.startsWith("workspace:"))
              throw new Error(`${pkg.file}: unknown producer ${name}`);
            if (!version) return [];
            if (spec.startsWith("workspace:") && spec !== "workspace:*")
              throw new Error(`${pkg.file}: unsupported producer version ${name}: ${spec}`);
            return [[name, spec === "workspace:*" ? version : spec]];
          }),
      );
      return [
        pkg.name,
        {
          version: pkg.version,
          manifest: pkg.file,
          exports: pkg.exports,
          dependencies,
          ...producerFiles(repo, pkg.directory),
        },
      ];
    }),
  );
  const schemaBytes = repo.read(sourceSchemaPath);
  const index = { schema: 1, schemaSha256: sha256(schemaBytes), producers };
  try {
    const schema = object(readJson(schemaBytes, sourceSchemaPath), sourceSchemaPath);
    const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
    if (!validate(index)) throw new Error(JSON.stringify(validate.errors));
  } catch (cause) {
    throw new Error(
      `${sourceSchemaPath}: invalid source index schema or incompatible generated index`,
      { cause },
    );
  }
  return index;
}

export function assertIndex(expected: unknown, actual: unknown, path: string) {
  if (isRecord(expected) && isRecord(actual)) {
    for (const key of Object.keys(actual)) {
      if (!Object.hasOwn(expected, key)) throw new Error(`${path}: stale or unknown key ${key}`);
    }
    for (const [key, value] of Object.entries(expected)) {
      assertIndex(value, Object.hasOwn(actual, key) ? actual[key] : undefined, `${path} → ${key}`);
    }
    return;
  }
  if (!isDeepStrictEqual(expected, actual))
    throw new Error(
      `${path}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`,
    );
}

export function verifySourceIndex(repo: RepositoryFiles) {
  const expected = buildSourceIndex(repo);
  const stored = repo.read(sourceIndexPath).toString();
  const actual = readJson(stored, sourceIndexPath);
  assertIndex(
    expected.schemaSha256,
    isRecord(actual) ? actual.schemaSha256 : undefined,
    `${sourceIndexPath} → ${sourceSchemaPath} fingerprint`,
  );
  assertIndex(expected, actual, sourceIndexPath);
  if (stored !== json(expected))
    throw new Error(`${sourceIndexPath}: noncanonical bytes; run contract-index.ts update`);
  return expected;
}
