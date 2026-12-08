import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../registry/motion-delivery.ts";
import { apiOf, compareApis } from "./api-diff.ts";
import { fileSha256 } from "./gateway-inventory.ts";
import { tempDirectory } from "./temp-directory.ts";

const REGISTRY = "https://registry.npmjs.org/";
const PACKAGES = {
  contracts: {
    entries: { ".": "dist/index.d.ts", "./testing": "dist/testing.d.ts" },
    schemas: ["schema/product-manifest.v1.json"],
  },
  "shell-sdk": {
    entries: { ".": "dist/index.d.ts", "./react": "dist/react.d.ts" },
    schemas: [],
  },
} as const;

type Package = {
  name: string;
  version: string;
  exports: Record<string, unknown>;
};

function manifest(text: string, name: string): Package {
  const pkg: unknown = JSON.parse(text);
  if (
    !isRecord(pkg) ||
    pkg.name !== name ||
    typeof pkg.version !== "string" ||
    !isRecord(pkg.exports)
  ) {
    throw new Error(`Missing package identity or exports for ${name}`);
  }
  return { name, version: pkg.version, exports: pkg.exports };
}

function npm(args: string[], cwd: string): unknown {
  return JSON.parse(
    execFileSync(
      "npm",
      [...args, "--json", "--prefer-online", "--registry", REGISTRY, "--ignore-scripts"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ),
  ) as unknown;
}

function latestPublishedVersion(name: string, cwd: string): string {
  let data: unknown;
  try {
    data = npm(["view", name, "versions", "time"], cwd);
  } catch (cause) {
    throw new Error(`Cannot read published version record for ${name} from ${REGISTRY}`, { cause });
  }
  if (!isRecord(data) || !Array.isArray(data.versions) || !isRecord(data.time)) {
    throw new Error(`No published version record for ${name}`);
  }
  const times = data.time;
  const versions = data.versions.map((version: unknown) => {
    if (typeof version !== "string" || typeof times[version] !== "string") {
      throw new Error(`Invalid publication record for ${name}`);
    }
    const time = Date.parse(times[version]);
    if (!Number.isFinite(time)) throw new Error(`Invalid publication time for ${name}`);
    return { version, time };
  });
  const latest = versions.toSorted((a, b) => b.time - a.time)[0];
  if (!latest) throw new Error(`No published version record for ${name}`);
  return latest.version;
}

function publishedTarball(name: string, cwd: string) {
  const version = latestPublishedVersion(name, cwd);
  let result: unknown;
  try {
    result = npm(["pack", `${name}@${version}`], cwd);
  } catch (cause) {
    throw new Error(`Cannot retrieve published tarball for ${name}@${version}`, { cause });
  }
  const pack: unknown = Array.isArray(result) ? result[0] : undefined;
  if (
    !isRecord(pack) ||
    pack.name !== name ||
    pack.version !== version ||
    typeof pack.filename !== "string" ||
    !/^[\w.-]+\.tgz$/.test(pack.filename)
  ) {
    throw new Error(`No published tarball record for ${name}@${version}`);
  }
  const path = join(cwd, pack.filename);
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
    source: { name, version, registry: REGISTRY, tarballSha256: fileSha256(path) },
  };
}

function compareExports(before: Package, after: Package) {
  return Object.entries(before.exports).flatMap(([key, value]) =>
    JSON.stringify(value) === JSON.stringify(after.exports[key])
      ? []
      : [`${before.name}: changed or removed package export ${key}`],
  );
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
    if (key === "items" || key === "not" || key === "additionalProperties") {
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

export function checkPublishedApi(root: string) {
  using temp = tempDirectory("od-published-api-");
  const packages = Object.entries(PACKAGES).map(([directory, config]) => {
    const name = `@opendesignai/${directory}`;
    const currentDir = join(root, "packages", directory);
    const current = manifest(readFileSync(join(currentDir, "package.json"), "utf8"), name);
    const published = publishedTarball(name, temp.path);
    const breaking = compareExports(published.pkg, current);
    const entries = Object.entries(config.entries).map(([subpath, declarations]) => {
      const entry = subpath === "." ? name : `${name}/${subpath.slice(2)}`;
      const path = join(currentDir, declarations);
      const before = apiOf(published.read(declarations));
      if (!before.size) throw new Error(`Missing published declarations for ${entry}`);
      const comparison = compareApis(before, apiOf(readFileSync(path, "utf8")), entry);
      breaking.push(...comparison.breaking.map((change) => `${entry}: ${change}`));
      return { entry, sha256: fileSha256(path) };
    });
    const schemas = config.schemas.map((schema) => {
      const path = join(currentDir, schema);
      breaking.push(
        ...compareSchema(
          JSON.parse(published.read(schema)) as unknown,
          JSON.parse(readFileSync(path, "utf8")) as unknown,
          schema,
        ),
      );
      return { schema, sha256: fileSha256(path) };
    });
    return {
      baseline: published.source,
      candidate: { name, version: current.version, exports: current.exports, entries, schemas },
      breaking,
    };
  });
  return { kind: "published-api", packages };
}
