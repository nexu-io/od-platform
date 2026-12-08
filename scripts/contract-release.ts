import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildReleaseIndex,
  findReleaseIndex,
  releaseManifest,
  releaseSource,
} from "./lib/contract-release.ts";
import { json } from "./lib/contract-index.ts";

function readCanonical(path: string): unknown {
  const stored = readFileSync(path, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(stored) as unknown;
  } catch (cause) {
    throw new Error(`${path}: invalid JSON`, { cause });
  }
  if (stored !== json(value)) throw new Error(`${path}: noncanonical JSON bytes`);
  return value;
}

const root = resolve(import.meta.dirname, "..");
const [command, ref, target, ...args] = process.argv.slice(2);
if (!ref || !target || !args.length)
  throw new Error(
    "Usage: contract-release.ts manifest|index <tag-or-commit> <pack-dir> <package>... | lookup <commit> <integrity> <index.json>...",
  );
if (command === "lookup") {
  process.stdout.write(json(findReleaseIndex(ref, target, args.map(readCanonical))));
} else {
  const source = releaseSource(root, ref);
  const path = join(target, "release-manifest.json");
  if (command === "manifest") writeFileSync(path, json(releaseManifest(root, source, args)));
  else if (command === "index") {
    const manifest = readCanonical(path);
    writeFileSync(
      join(target, "contract-index.json"),
      json(buildReleaseIndex(root, source, manifest, args, target)),
    );
  } else throw new Error(`Unknown command ${command}`);
}
