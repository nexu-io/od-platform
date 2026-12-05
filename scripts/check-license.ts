#!/usr/bin/env node
// License check. The repository is licensed under Apache-2.0, with the text in LICENSE at the
// root.
//
// 1. Every package.json in the workspace (the root, apps/*, packages/*, the private test
//    packages in fixtures/* and e2e) says `"license": "Apache-2.0"`.
// 2. Every package under packages/ is published to npm, so its tarball must carry the license
//    text. The packages keep no copy of their own: when a package has no LICENSE, `pnpm pack`
//    adds the workspace root's. Publishing goes through pnpm anyway, since only pnpm rewrites
//    the `workspace:*` dependencies. The check packs each package and compares the LICENSE in
//    the tarball with the root one, byte for byte, so a stale copy in a package or a pnpm that
//    stops adding the root's fails here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pnpm } from "./lib/pnpm.ts";

const LICENSE_ID = "Apache-2.0";
const root = resolve(import.meta.dirname, "..");
const failures = [];

const licensePath = join(root, "LICENSE");
const license = existsSync(licensePath) ? readFileSync(licensePath) : null;
if (!license) failures.push("LICENSE is missing at the repository root");
else if (!/^\s*Apache License\s+Version 2\.0, January 2004\s/.test(license.toString("utf8"))) {
  failures.push("LICENSE at the repository root is not the Apache License 2.0");
}

const workspaceDirs = [
  ...["apps", "packages", "fixtures"].flatMap((parent) =>
    readdirSync(join(root, parent), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && existsSync(join(root, parent, entry.name, "package.json")),
      )
      .map((entry) => `${parent}/${entry.name}`),
  ),
  "e2e",
];
for (const dir of [".", ...workspaceDirs]) {
  const manifest: { license?: unknown } = JSON.parse(
    readFileSync(join(root, dir, "package.json"), "utf8"),
  );
  if (manifest.license !== LICENSE_ID) {
    failures.push(
      `${dir}/package.json: "license" is ${JSON.stringify(manifest.license)}, expected "${LICENSE_ID}"`,
    );
  }
}

const work = mkdtempSync(join(tmpdir(), "od-license-"));
try {
  for (const dir of workspaceDirs.filter((d) => d.startsWith("packages/"))) {
    const destination = join(work, dir.replace("/", "-"));
    mkdirSync(destination);
    pnpm(["pack", "--pack-destination", destination], join(root, dir), [
      "ignore",
      "ignore",
      "inherit",
    ]);
    const [tarball] = readdirSync(destination).filter((file) => file.endsWith(".tgz"));
    if (!tarball) {
      failures.push(`${dir}: pnpm pack produced no tarball`);
      continue;
    }
    const path = join(destination, tarball);
    const contents = execFileSync("tar", ["-tzf", path], { encoding: "utf8" }).split("\n");
    if (!contents.includes("package/LICENSE")) {
      failures.push(`${dir}: ${tarball} has no LICENSE`);
      continue;
    }
    const packed = execFileSync("tar", ["-xOzf", path, "package/LICENSE"]);
    if (license && !packed.equals(license)) {
      failures.push(`${dir}: the LICENSE in ${tarball} differs from the repository's LICENSE`);
      continue;
    }
    console.log(`${tarball}: carries the repository's LICENSE`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error("License check failed:");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `License check OK: ${workspaceDirs.length + 1} package.json files declare ${LICENSE_ID}.`,
);
