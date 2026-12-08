import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../registry/motion-delivery.ts";

export const sourceIndexPath = "registry/contract-index.json";
export const sourceSchemaPath = "registry/contract-index.schema.json";

function sha256(bytes: Buffer | string) {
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
  const listing = commit
    ? git(root, "ls-tree", "-r", "--name-only", "-z", commit)
    : git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z");
  const files = [...new Set(listing.toString().split("\0").filter(Boolean))].toSorted();
  return {
    files: commit ? files : files.filter((file) => existsSync(join(root, file))),
    read(file: string): Buffer {
      if (commit) return git(root, "show", `${commit}:${file}`);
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

function manifest(repo: RepositoryFiles, file: string) {
  const pkg = object(JSON.parse(repo.read(file).toString()), file);
  if (pkg.private === true || !isRecord(pkg.publishConfig)) return undefined;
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

function producerFiles(repo: RepositoryFiles, directory: string) {
  const files = repo.files.filter((file) => file.startsWith(`${directory}/`));
  const under = (prefix: string) =>
    files.filter((file) => file.startsWith(`${directory}/${prefix}/`));
  return {
    sources: fingerprints(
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
  return { schema: 1, schemaSha256: sha256(repo.read(sourceSchemaPath)), producers };
}

function assertIndex(expected: unknown, actual: unknown, path: string) {
  if (isRecord(expected) && isRecord(actual)) {
    for (const key of Object.keys(actual)) {
      if (!Object.hasOwn(expected, key)) throw new Error(`${path}: stale or unknown key ${key}`);
    }
    for (const [key, value] of Object.entries(expected)) {
      assertIndex(value, actual[key], `${path} → ${key}`);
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
  const actual: unknown = JSON.parse(stored);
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
