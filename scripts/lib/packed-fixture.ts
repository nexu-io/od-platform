import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pnpm } from "./pnpm.ts";

const root = resolve(import.meta.dirname, "../..");

export type PackageToPack = { name: string; dir: string; files: [string, ...string[]] };

/** Packs one package into `destination`, checks the tarball's files, returns its file name. */
export function pack({ name, dir, files }: PackageToPack, destination: string) {
  if (!existsSync(join(dir, files[0]))) throw new Error(`${name} is not built; run \`pnpm build\``);
  const before = new Set(readdirSync(destination));
  pnpm(["pack", "--pack-destination", destination], dir);
  const [tarball] = readdirSync(destination).filter(
    (file) => file.endsWith(".tgz") && !before.has(file),
  );
  if (!tarball) throw new Error(`pnpm pack produced no tarball for ${name}`);
  const contents = execFileSync("tar", ["-tzf", join(destination, tarball)], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .toSorted();
  console.log(`${tarball}:\n${contents.map((file) => `  ${file}`).join("\n")}`);
  for (const file of files) {
    if (!contents.includes(`package/${file}`)) throw new Error(`${tarball} is missing ${file}`);
  }
  if (contents.some((file) => file.startsWith("package/src/"))) {
    throw new Error(`${tarball} contains source files`);
  }
  return tarball;
}

/** Exact versions from the `catalog:` block of pnpm-workspace.yaml. */
export function readCatalog(names: readonly string[], directory = root) {
  const catalog: Record<string, string> = {};
  let inside = false;
  for (const line of readFileSync(join(directory, "pnpm-workspace.yaml"), "utf8").split("\n")) {
    if (/^catalog:\s*$/.test(line)) inside = true;
    else if (/^\S/.test(line)) inside = false;
    const match = inside ? /^\s+"?([^":#\s]+)"?:\s*([^\s#]+)/.exec(line) : null;
    if (match?.[1] && match[2]) catalog[match[1]] = match[2];
  }
  for (const name of names) {
    if (!catalog[name]) throw new Error(`no ${name} version in the pnpm-workspace.yaml catalog`);
  }
  return catalog;
}
