import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { assertPackedBoundary } from "./package-boundary.ts";
import { tempDirectory } from "./temp-directory.ts";

function tarball(root: string, files: Record<string, string>, withDirectories = false) {
  const members = withDirectories
    ? ["package"]
    : Object.keys(files).map((file) => `package/${file}`);
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, "package", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  const archive = join(root, "example.tgz");
  execFileSync("tar", ["-czf", archive, "-C", root, ...members]);
  return archive;
}

it.each([
  ["dist/index.js", 'export * from "../registry/release.js";', "../registry/release.js"],
  [
    "dist/index.d.ts",
    'export type T = import("../../registry/types.js").T;',
    "../../registry/types.js",
  ],
  ["dist/index.js", "// ../../registry/release.ts", "../../registry/release.ts"],
  ["dist/index.js", "//../../registry/release.ts", "../../registry/release.ts"],
  ["dist/index.js", 'export * from "../../package/dist/index.js";', "../../package/dist/index.js"],
  [
    "dist/chunk.js.map",
    '{"sources":["../../../registry/release.ts"]}',
    "../../../registry/release.ts",
  ],
  [
    "package.json",
    '{"dependencies":{"local":"file:../../packages/local"}}',
    "../../packages/local",
  ],
])("rejects an unpacked path in %s", (file, contents, path) => {
  using work = tempDirectory("od-package-boundary-test-");
  const archive = tarball(work.path, { [file]: contents });
  expect(() => assertPackedBoundary(archive)).toThrow(
    `package/${file} refers outside the packed package: ${path}`,
  );
});

it("allows valid parent-relative paths entirely inside a tarball with directory entries", () => {
  using work = tempDirectory("od-package-boundary-test-");
  const archive = tarball(
    work.path,
    {
      "dist/index.js": 'export const path = "/a/../b";',
      "dist/nested/chunk.js": 'export * from "../index.js";',
    },
    true,
  );
  expect(() => assertPackedBoundary(archive)).not.toThrow();
});
