import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { get } from "node:https";
import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import { isRecord } from "../../registry/motion-delivery.ts";
import { apiOf, compareApis, type Api } from "./api-diff.ts";
import { resolveMovedTypes } from "./api-moved-types.ts";
import { fileSha256 } from "./gateway-inventory.ts";
import { tempDirectory } from "./temp-directory.ts";
import { sharedApiConfig } from "./shared-api-config.ts";

const REGISTRY = "https://registry.npmjs.org/";

type Package = {
  name: string;
  version: string;
  exports: Record<string, unknown>;
};

function validExportMap(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Object.hasOwn(value, ".") &&
    value["."] !== null &&
    Object.keys(value).every((key) => key === "." || key.startsWith("./"))
  );
}

function manifest(text: string, name: string): Package {
  const pkg: unknown = JSON.parse(text);
  if (
    !isRecord(pkg) ||
    pkg.name !== name ||
    typeof pkg.version !== "string" ||
    !validExportMap(pkg.exports)
  ) {
    throw new Error(`Missing package identity or exports for ${name}`);
  }
  return { name, version: pkg.version, exports: pkg.exports };
}

function registryBytes(url: URL, accept?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const request = get(
      url,
      {
        signal: AbortSignal.timeout(30_000),
        ...(accept && { headers: { Accept: accept } }),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Registry returned HTTP ${response.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    request.on("error", reject);
  });
}

async function latestPublishedVersion(name: string) {
  let data: unknown;
  try {
    data = JSON.parse(
      (
        await registryBytes(new URL(encodeURIComponent(name), REGISTRY), "application/json")
      ).toString("utf8"),
    ) as unknown;
  } catch (cause) {
    throw new Error(`Cannot read published version record for ${name} from ${REGISTRY}`, { cause });
  }
  if (!isRecord(data) || !isRecord(data.versions) || !isRecord(data.time)) {
    throw new Error(`No published version record for ${name}`);
  }
  const times = data.time;
  const versions = Object.entries(data.versions).map(([version, record]) => {
    if (!isRecord(record) || record.version !== version || typeof times[version] !== "string") {
      throw new Error(`Invalid publication record for ${name}`);
    }
    const time = Date.parse(times[version]);
    if (!Number.isFinite(time)) throw new Error(`Invalid publication time for ${name}`);
    return { version, time, dist: record.dist };
  });
  const latest = versions.toSorted((a, b) => b.time - a.time)[0];
  if (!latest) throw new Error(`No published version record for ${name}`);
  return latest;
}

async function publishedTarball(name: string, cwd: string) {
  const { version, dist } = await latestPublishedVersion(name);
  if (!isRecord(dist) || typeof dist.tarball !== "string" || typeof dist.integrity !== "string") {
    throw new Error(`No published tarball record for ${name}@${version}`);
  }
  const url = new URL(dist.tarball);
  if (url.origin !== new URL(REGISTRY).origin || url.username || url.password) {
    throw new Error(`Unexpected registry tarball origin for ${name}@${version}`);
  }
  let contents: Buffer;
  try {
    contents = await registryBytes(url);
  } catch (cause) {
    throw new Error(`Cannot retrieve published tarball for ${name}@${version}`, { cause });
  }
  const integrity = `sha512-${createHash("sha512").update(contents).digest("base64")}`;
  if (integrity !== dist.integrity)
    throw new Error(`Published tarball integrity mismatch for ${name}@${version}`);
  const path = join(cwd, `${name.slice(name.lastIndexOf("/") + 1)}.tgz`);
  writeFileSync(path, contents);
  const read = (file: string) =>
    execFileSync("tar", ["-xOf", path, `package/${file}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const pkg = manifest(read("package.json"), name);
  if (pkg.version !== version)
    throw new Error(`Published tarball version does not match ${version}`);
  return {
    pkg,
    read,
    source: {
      name,
      version,
      registry: REGISTRY,
      tarball: url.href,
      tarballSha256: fileSha256(path),
      integrity,
    },
  };
}

function compareExports(before: Package, after: Package) {
  return Object.entries(before.exports).flatMap(([key, value]) =>
    JSON.stringify(value) === JSON.stringify(after.exports[key])
      ? []
      : [`${before.name}: changed or removed package export ${key}`],
  );
}

export function publishedEntryExists(
  before: Package,
  after: Package,
  subpath: string,
  allowAddition = false,
) {
  if (
    before.name !== after.name ||
    !validExportMap(before.exports) ||
    !validExportMap(after.exports)
  )
    throw new Error(`Invalid published package manifest for ${after.name}`);
  if (Object.hasOwn(before.exports, subpath)) {
    if (before.exports[subpath] === null)
      throw new Error(`Invalid published export ${before.name} ${subpath}`);
    return true;
  }
  if (!allowAddition) throw new Error(`Missing published export ${before.name} ${subpath}`);
  if (Object.keys(before.exports).some((key) => key.includes("*") || key.endsWith("/")))
    throw new Error(`Cannot bootstrap ${subpath}: old package uses pattern or folder exports`);
  if (!Object.hasOwn(after.exports, subpath) || after.exports[subpath] === null)
    throw new Error(`Missing candidate export ${after.name} ${subpath}`);
  return false;
}

function schemaOf(text: string, path: string, source: string) {
  try {
    const schema: unknown = JSON.parse(text);
    if (!isRecord(schema)) throw new Error("Expected an object");
    new Ajv2020({ strict: true }).compile(schema);
    return schema;
  } catch (cause) {
    throw new Error(
      `Invalid ${source} schema at ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

function compareSchema(before: unknown, after: unknown, path: string): string[] {
  if (!isRecord(before) || !isRecord(after)) {
    return isDeepStrictEqual(before, after) ? [] : [`Changed schema at ${path}`];
  }
  const annotations = new Set(["description", "title", "$comment"]);
  const errors = Object.keys(before).flatMap((key) => {
    if (annotations.has(key)) return [];
    const oldValue = before[key];
    const newValue = after[key];
    if (isRecord(oldValue) && isRecord(newValue) && (key === "$defs" || key === "properties")) {
      const allowedAdditions =
        key === "$defs" ||
        ((before.additionalProperties === undefined || before.additionalProperties === true) &&
          before.patternProperties === undefined &&
          before.unevaluatedProperties === undefined);
      const members = Object.keys(oldValue).flatMap((member) =>
        compareSchema(oldValue[member], newValue[member], `${path}.${key}.${member}`),
      );
      if (!allowedAdditions) {
        for (const member of Object.keys(newValue)) {
          if (!Object.hasOwn(oldValue, member))
            members.push(`Added schema constraint at ${path}.${key}.${member}`);
        }
      }
      return members;
    }
    if (key === "items" || key === "additionalProperties") {
      return compareSchema(oldValue, newValue, `${path}.${key}`);
    }
    return isDeepStrictEqual(oldValue, newValue) ? [] : [`Changed schema at ${path}.${key}`];
  });
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key) && !annotations.has(key)) {
      errors.push(`Added schema constraint at ${path}.${key}`);
    }
  }
  return errors;
}

export async function checkPublishedApi(
  root: string,
  configuration?: ReturnType<typeof sharedApiConfig>,
) {
  using temp = tempDirectory("od-published-api-");
  const packages = [];
  const built = new Map<string, Api>();
  const comparisons: { entry: string; before: Api; breaking: string[] }[] = [];
  for (const config of sharedApiConfig(root, configuration)) {
    const { directory } = config;
    const name = `@opendesignai/${directory}`;
    const currentDir = join(root, "packages", directory);
    const current = manifest(readFileSync(join(currentDir, "package.json"), "utf8"), name);
    const published = await publishedTarball(name, temp.path);
    const breaking = compareExports(published.pkg, current);
    const entries = config.entries.map(({ subpath, stem, bootstrap }) => {
      const declarations = `dist/${stem}.d.ts`;
      const entry = subpath === "." ? name : `${name}/${subpath.slice(2)}`;
      const path = join(currentDir, declarations);
      const after = apiOf(readFileSync(path, "utf8"));
      if (!after.size) throw new Error(`Missing built declarations for ${entry}`);
      built.set(entry, after);
      const existing = publishedEntryExists(published.pkg, current, subpath, bootstrap);
      if (existing) {
        const before = apiOf(published.read(declarations));
        if (!before.size) throw new Error(`Missing published declarations for ${entry}`);
        comparisons.push({ entry, before, breaking });
      }
      return { entry, sha256: fileSha256(path), ...(!existing && { comparison: "addition" }) };
    });
    const schemas = config.schemas.map(({ path: schema, bootstrap }) => {
      const path = join(currentDir, schema);
      const after = schemaOf(readFileSync(path, "utf8"), schema, "candidate");
      const existing = publishedEntryExists(published.pkg, current, `./${schema}`, bootstrap);
      if (existing)
        breaking.push(
          ...compareSchema(schemaOf(published.read(schema), schema, "published"), after, schema),
        );
      return { schema, sha256: fileSha256(path), ...(!existing && { comparison: "addition" }) };
    });
    packages.push({
      baseline: published.source,
      candidate: { name, version: current.version, exports: current.exports, entries, schemas },
      breaking,
    });
  }
  for (const { entry, before, breaking } of comparisons) {
    const comparison = compareApis(
      before,
      resolveMovedTypes(before, built.get(entry)!, built),
      entry,
    );
    breaking.push(...comparison.breaking.map((change) => `${entry}: ${change}`));
  }
  return { kind: "published-api", packages };
}
