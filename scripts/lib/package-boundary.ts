import { execFileSync } from "node:child_process";
import { posix } from "node:path";

export function assertPackedBoundary(tarball: string) {
  const entries = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
    .split("\n")
    .filter((entry) => entry && !entry.endsWith("/"));
  const files = entries.map((entry) => entry.slice("package/".length));
  for (const entry of entries) {
    if (!entry.startsWith("package/")) throw new Error(`${tarball}: unexpected member ${entry}`);
    const contents = execFileSync("tar", ["-xOzf", tarball, entry], { encoding: "utf8" });
    for (const [, path = ""] of contents.matchAll(
      /(?:^\s*\/\/\s*|(?<![\w./-]))(\.\.?\/[\w@.%+/-]*)/gm,
    )) {
      if (!path.split("/").includes("..")) continue;
      const target = posix
        .join(posix.dirname(entry.slice("package/".length)), path)
        .replace(/\/$/, "");
      if (
        target !== ".." &&
        !target.startsWith("../") &&
        (target === "." ||
          files.includes(target) ||
          files.some((file) => file.startsWith(`${target}/`)))
      ) {
        continue;
      }
      throw new Error(`${tarball}: ${entry} refers outside the packed package: ${path}`);
    }
  }
}
