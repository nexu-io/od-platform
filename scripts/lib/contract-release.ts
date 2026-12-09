import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import sourceSchema from "../../registry/contract-index.schema.json" with { type: "json" };
import { isRecord } from "../../registry/motion-delivery.ts";
import {
  assertIndex,
  json,
  repositoryCommit,
  repositoryFiles,
  sha256,
  verifySourceIndex,
} from "./contract-index.ts";
import { readCatalog } from "./packed-fixture.ts";

type SourceIndex = ReturnType<typeof verifySourceIndex>;
type Producer = SourceIndex["producers"][string];
type Hashes = Record<string, string>;
const sourceShape = new Ajv2020({ strict: true }).compile<SourceIndex>(sourceSchema);

function tree(root: string, relative: string): string[] {
  return readdirSync(join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const file = posix.join(relative, entry.name);
    if (entry.isDirectory()) return tree(root, file);
    if (!entry.isFile()) throw new Error(`${join(root, file)}: expected a regular file`);
    return [file];
  });
}

function apiFiles(files: Hashes) {
  return Object.fromEntries(
    Object.entries(files).filter(
      ([file]) => /\.d\.[cm]?ts$/.test(file) || file.startsWith("schema/"),
    ),
  );
}

function normalizedManifest(
  root: string,
  source: SourceIndex,
  manifest: Record<string, unknown>,
  path: string,
) {
  const result = structuredClone(manifest);
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const dependencies = result[field];
    if (!isRecord(dependencies)) continue;
    const names = Object.keys(dependencies).filter((name) => dependencies[name] === "catalog:");
    const catalog = names.length ? readCatalog(names, root) : {};
    for (const [name, version] of Object.entries(dependencies)) {
      if (version === "catalog:") dependencies[name] = catalog[name];
      else if (version === "workspace:*" && source.producers[name])
        dependencies[name] = source.producers[name].version;
      else if (typeof version !== "string" || /^(?:workspace|catalog):/.test(version))
        throw new Error(`${path}: unsupported ${field}.${name} ${String(version)}`);
    }
  }
  return result;
}

function packageFiles(root: string, source: SourceIndex, name: string, producer: Producer) {
  const directory = join(root, dirname(producer.manifest));
  const manifest: unknown = JSON.parse(readFileSync(join(root, producer.manifest), "utf8"));
  if (
    !isRecord(manifest) ||
    !Array.isArray(manifest.files) ||
    !manifest.files.length ||
    manifest.files.some((file: unknown) => file !== "dist" && file !== "schema")
  ) {
    throw new Error(
      `${name}: ${producer.manifest} has unsupported pack files; expected dist and/or schema`,
    );
  }
  const files: Hashes = Object.fromEntries(
    manifest.files
      .flatMap((folder: string) => tree(directory, folder))
      .toSorted()
      .map((file) => [file, sha256(readFileSync(join(directory, file)))]),
  );
  files.LICENSE = sha256(readFileSync(join(root, "LICENSE")));
  for (const [file, hash] of Object.entries(producer.schemas)) {
    assertIndex(hash, files[file.slice(dirname(producer.manifest).length + 1)], `${name}: ${file}`);
  }
  const api = apiFiles(files);
  if (!Object.keys(api).length) throw new Error(`${name}: no built API declarations or schemas`);
  return {
    version: producer.version,
    packageJson: normalizedManifest(root, source, manifest, producer.manifest),
    apiSnapshots: producer.apiSnapshots,
    api,
    files,
  };
}

export function releaseSource(root: string, ref: string) {
  const commit = repositoryCommit(root, ref);
  if (commit !== repositoryCommit(root, "HEAD"))
    throw new Error(`Build checkout does not match release commit ${commit}`);
  const changed = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
  });
  if (changed) throw new Error(`Release checkout must be clean at ${commit}:\n${changed}`);
  const index = verifySourceIndex(repositoryFiles(root, commit));
  return { commit, index };
}

type ReleaseSource = ReturnType<typeof releaseSource>;

export function releaseManifest(root: string, source: ReleaseSource, names: string[]) {
  if (!names.length || new Set(names).size !== names.length)
    throw new Error("Specify unique release package names");
  const packages = Object.fromEntries(
    names.toSorted().map((name) => {
      const producer = source.index.producers[name];
      if (!producer) throw new Error(`${name}: missing from source producer graph`);
      return [name, packageFiles(root, source.index, name, producer)];
    }),
  );
  return {
    schema: 1,
    commit: source.commit,
    sourceIndexSha256: sha256(json(source.index)),
    packages,
  };
}

function tar(contents: Buffer, ...args: string[]) {
  return execFileSync("tar", args, {
    input: contents,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

export function inspectPackedPackage(tarball: string, name: string) {
  const contents = readFileSync(tarball);
  const types = tar(contents, "-tvzf", "-").toString().split("\n").filter(Boolean);
  if (types.some((entry) => !/^[-d]/.test(entry)))
    throw new Error(`${name}: ${tarball} contains a non-regular package member`);
  const members = tar(contents, "-tzf", "-").toString().split("\n").filter(Boolean);
  const seen = new Set<string>();
  const files: Hashes = {};
  let manifest: unknown;
  let packageJsonSha256 = "";
  for (const member of members) {
    const directory = member.endsWith("/");
    const path = directory ? member.slice(0, -1) : member;
    if (
      (!(directory && path === "package") && !/^package\/(?:[\w.@+-]+\/)*[\w.@+-]+$/.test(path)) ||
      path.split("/").some((part) => part === "." || part === "..") ||
      seen.has(path)
    ) {
      throw new Error(`${name}: invalid or duplicate tarball member ${member}`);
    }
    seen.add(path);
    if (directory) continue;
    const file = member.slice("package/".length);
    const bytes = tar(contents, "-xOzf", "-", member);
    if (file === "package.json") {
      manifest = JSON.parse(bytes.toString());
      packageJsonSha256 = sha256(bytes);
    } else files[file] = sha256(bytes);
  }
  if (!isRecord(manifest)) throw new Error(`${name}: missing packed package.json`);
  return {
    manifest,
    packageJsonSha256,
    files,
    integrity: `sha512-${createHash("sha512").update(contents).digest("base64")}`,
    tarballSha256: sha256(contents),
  };
}

function verifyProducer(source: SourceIndex, name: string, packed: Record<string, unknown>) {
  const producer = source.producers[name]!;
  const path = `${name}: package/package.json`;
  assertIndex(name, packed.name, `${path} → name`);
  assertIndex(producer.version, packed.version, `${path} → version`);
  assertIndex(json(producer.exports), json(packed.exports), `${path} → exports`);
  const dependencies = isRecord(packed.dependencies) ? packed.dependencies : {};
  const edges = Object.fromEntries(
    Object.entries(dependencies).filter(([dependency]) =>
      Object.hasOwn(source.producers, dependency),
    ),
  );
  assertIndex(producer.dependencies, edges, `${path} → producer graph dependencies`);
}

export function buildReleaseIndex(
  root: string,
  source: ReleaseSource,
  manifest: unknown,
  names: string[],
  packDirectory: string,
) {
  const expected = releaseManifest(root, source, names);
  assertIndex(expected, manifest, "release-manifest.json");
  if (json(expected) !== json(manifest))
    throw new Error("release-manifest.json: noncanonical key order");
  const packages = Object.fromEntries(
    Object.entries(expected.packages).map(([name, pkg]) => {
      const tarball = `${posix.basename(name)}.tgz`;
      const packed = inspectPackedPackage(join(packDirectory, tarball), name);
      verifyProducer(source.index, name, packed.manifest);
      assertIndex(pkg.packageJson, packed.manifest, `${name}: package/package.json`);
      assertIndex(pkg.api, apiFiles(packed.files), `${name}: release-manifest.json API`);
      assertIndex(pkg.files, packed.files, `${name}: packed files`);
      return [
        name,
        { ...pkg, tarball, integrity: packed.integrity, tarballSha256: packed.tarballSha256 },
      ];
    }),
  );
  return {
    schema: 1,
    commit: source.commit,
    sourceIndexSha256: expected.sourceIndexSha256,
    releaseManifestSha256: sha256(json(expected)),
    sourceIndex: source.index,
    packages,
  };
}

function validIntegrity(value: unknown) {
  return typeof value === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value);
}

function hashes(value: unknown, label: string): Hashes {
  if (
    !isRecord(value) ||
    Object.entries(value).some(
      ([path, hash]) =>
        !/^(?:LICENSE|(?:dist|schema)\/(?:[\w.@+-]+\/)*[\w.@+-]+)$/.test(path) ||
        path.split("/").some((part) => part === "." || part === "..") ||
        typeof hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(hash),
    )
  )
    throw new Error(`Invalid release hashes: ${label}`);
  return value as Hashes;
}

function validateManifestEntry(source: SourceIndex, name: string, entry: Record<string, unknown>) {
  assertIndex(
    ["api", "apiSnapshots", "files", "packageJson", "version"],
    Object.keys(entry).toSorted(),
    `${name}: release manifest fields`,
  );
  const producer = source.producers[name];
  if (!Object.hasOwn(source.producers, name) || !producer || !isRecord(entry.packageJson))
    throw new Error(`${name}: invalid source producer or manifest`);
  verifyProducer(source, name, entry.packageJson);
  assertIndex(producer.version, entry.version, `${name}: release manifest version`);
  assertIndex(producer.apiSnapshots, entry.apiSnapshots, `${name}: API snapshots`);
  const files = hashes(entry.files, name);
  const api = apiFiles(files);
  if (!Object.keys(api).length || !Object.hasOwn(files, "LICENSE"))
    throw new Error(`${name}: missing release API or license`);
  assertIndex(api, entry.api, `${name}: release API`);
  const prefix = `${posix.dirname(producer.manifest)}/`;
  const schemas = Object.fromEntries(
    Object.entries(producer.schemas).map(([path, hash]) => {
      if (!path.startsWith(`${prefix}schema/`))
        throw new Error(`${name}: invalid source schema path ${path}`);
      return [path.slice(prefix.length), hash];
    }),
  );
  assertIndex(
    schemas,
    Object.fromEntries(Object.entries(files).filter(([file]) => file.startsWith("schema/"))),
    `${name}: release schemas`,
  );
}

export function findReleaseIndex(commit: string, integrity: string, indexes: unknown[]) {
  if (!/^[a-f0-9]{40}$/.test(commit) || !validIntegrity(integrity))
    throw new Error("Expected a full Git commit SHA and npm SHA-512 integrity");
  const matches = indexes.filter(
    (index) =>
      isRecord(index) &&
      index.schema === 1 &&
      index.commit === commit &&
      isRecord(index.packages) &&
      Object.values(index.packages).some((pkg) => isRecord(pkg) && pkg.integrity === integrity),
  );
  if (matches.length !== 1)
    throw new Error(
      `Expected one contract index for ${commit} + ${integrity}; found ${matches.length}`,
    );
  const index = matches[0];
  if (!isRecord(index) || !isRecord(index.packages) || !sourceShape(index.sourceIndex))
    throw new Error("contract-index.json: invalid release index or sourceIndex");
  const source = index.sourceIndex;
  assertIndex(
    ["commit", "packages", "releaseManifestSha256", "schema", "sourceIndex", "sourceIndexSha256"],
    Object.keys(index).toSorted(),
    "release index fields",
  );
  assertIndex(
    sha256(json(index.sourceIndex)),
    index.sourceIndexSha256,
    "contract-index.json sourceIndexSha256",
  );
  const packages = Object.fromEntries(
    Object.entries(index.packages).map(([name, pkg]) => {
      if (
        !isRecord(pkg) ||
        pkg.tarball !== `${posix.basename(name)}.tgz` ||
        !validIntegrity(pkg.integrity) ||
        typeof pkg.tarballSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(pkg.tarballSha256)
      ) {
        throw new Error(`contract-index.json: invalid tarball identity for ${name}`);
      }
      const {
        tarball: _tarball,
        integrity: _integrity,
        tarballSha256: _tarballSha256,
        ...manifest
      } = pkg;
      validateManifestEntry(source, name, manifest);
      return [name, manifest];
    }),
  );
  const manifest = { schema: 1, commit, sourceIndexSha256: index.sourceIndexSha256, packages };
  assertIndex(
    sha256(json(manifest)),
    index.releaseManifestSha256,
    "contract-index.json releaseManifestSha256",
  );
  return index;
}
