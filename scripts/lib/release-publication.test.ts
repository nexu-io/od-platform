import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");
const check = join(root, "scripts/check-release-publication.sh");
const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
const name = "@opendesignai/contracts";
const version = "1.0.0-alpha.2";

function simulate(mode: string) {
  using temporary = tempDirectory("od-release-publication-");
  const dir = temporary.path;
  mkdirSync(join(dir, "package"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    join(dir, "package/package.json"),
    JSON.stringify({ name, version: mode === "build-metadata" ? `${version}+build` : version }),
  );
  const tarball = join(dir, "contracts.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", dir, "package"]);
  const integrity = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
  const record = {
    name,
    version,
    dist: { integrity: mode === "different" ? "sha512-drift" : integrity },
  };
  const old = "1.0.0-alpha.1";
  const data = {
    name: mode === "wrong-package" ? "@example/other" : name,
    versions:
      mode === "empty"
        ? {}
        : {
            [old]: { ...record, version: old },
            ...(["same", "different"].includes(mode) && { [version]: record }),
          },
    time: {
      [old]: "2026-12-08T00:00:00Z",
      ...(["same", "different", "unpublished"].includes(mode) && {
        [version]: "2026-12-09T00:00:00Z",
      }),
    },
  };
  writeFileSync(join(dir, "registry.json"), JSON.stringify(data));
  writeFileSync(
    join(dir, "bin/curl"),
    `#!/bin/sh
test "$SCENARIO" != offline || exit 22
cat "$RUNNER_TEMP/registry.json"
`,
    { mode: 0o755 },
  );
  return spawnSync(
    "bash",
    [
      "-e",
      "-c",
      'export PATH="$1/bin:$PATH" RUNNER_TEMP="$1" SCENARIO="$2"; bash "$3" "$4"',
      "fixture",
      dir,
      mode,
      check,
      tarball,
    ],
    { encoding: "utf8" },
  );
}

describe("exact release publication preflight", () => {
  it.each([
    ["same", "published"],
    ["new", "unpublished"],
  ])("classifies %s registry evidence", (mode, expected) => {
    const result = simulate(mode);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(expected);
  });
  it.each(["different", "unpublished", "wrong-package", "offline", "empty", "build-metadata"])(
    "fails closed for %s",
    (mode) => {
      expect(simulate(mode).status).not.toBe(0);
    },
  );
  it.each([
    [false, ["contract-index.json", "release-manifest.json"], 0],
    [false, ["fake-contract-index.json.bak", "not-release-manifest.json"], 1],
    [false, ["contract-index.json"], 1],
    [true, ["contract-index.json", "release-manifest.json"], 1],
  ] as const)("requires exact archived assets: draft=%s names=%j", (isDraft, names, status) => {
    const filter = /jq -e '(\.isDraft == false[^']+)'/.exec(release)?.[1];
    expect(filter).toBeDefined();
    const result = spawnSync("bash", ["-e", "-c", 'jq -e "$1"', "fixture", filter!], {
      input: JSON.stringify({ isDraft, assets: names.map((assetName) => ({ name: assetName })) }),
      encoding: "utf8",
    });
    expect(result.status).toBe(status);
  });

  it("checks exact publication before archiving and never republishes a verified version", () => {
    expect(release).toContain("Reject reused npm versions before archiving");
    expect(release).toContain("Existing npm version has no prior immutable release evidence");
    expect(release).toContain("PUBLICATION_CHECK_SHA256");
    expect(release).toContain("Verified existing $name@$version; skipping publication.");
    expect(release).not.toContain('npm view "$name@$dist_tag"');
    expect(release).toContain("environment: npm");
    expect(release).toContain("id-token: write");
  });
});
