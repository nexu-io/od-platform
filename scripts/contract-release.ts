import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildReleaseIndex,
  findReleaseIndex,
  releaseManifest,
  releaseSource,
} from "./lib/contract-release.ts";
import { json } from "./lib/contract-index.ts";

const root = resolve(import.meta.dirname, "..");
const [command, ref, target, ...args] = process.argv.slice(2);
if (!ref || !target || !args.length)
  throw new Error(
    "Usage: contract-release.ts manifest|index <tag-or-commit> <pack-dir> <package>... | lookup <commit> <integrity> <index.json>...",
  );
if (command === "lookup") {
  process.stdout.write(
    json(
      findReleaseIndex(
        ref,
        target,
        args.map((file) => JSON.parse(readFileSync(file, "utf8")) as unknown),
      ),
    ),
  );
} else {
  const source = releaseSource(root, ref);
  const path = join(target, "release-manifest.json");
  if (command === "manifest") writeFileSync(path, json(releaseManifest(root, source, args)));
  else if (command === "index") {
    const stored = readFileSync(path, "utf8");
    const manifest: unknown = JSON.parse(stored);
    if (stored !== json(manifest)) throw new Error(`${path}: noncanonical manifest bytes`);
    writeFileSync(
      join(target, "contract-index.json"),
      json(buildReleaseIndex(root, source, manifest, args, target)),
    );
  } else throw new Error(`Unknown command ${command}`);
}
