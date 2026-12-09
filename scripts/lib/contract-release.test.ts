import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  json,
  repositoryCommit,
  repositoryFiles,
  sha256,
  verifySourceIndex,
} from "./contract-index.ts";
import {
  buildReleaseIndex,
  findReleaseIndex,
  releaseManifest,
  releaseSource,
} from "./contract-release.ts";
import { pnpm } from "./pnpm.ts";
import { buildCandidateReceipt } from "./candidate-receipt.ts";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");
const commit = repositoryCommit(root, "HEAD");
const source = { commit, index: verifySourceIndex(repositoryFiles(root)) };
const names = Object.keys(source.index.producers);
const sdk = "@opendesignai/shell-sdk";

function pack(directory: string, packages: string[]) {
  for (const name of packages) {
    pnpm(
      ["--filter", name, "pack", "--out", join(directory, `${posix.basename(name)}.tgz`)],
      root,
      "pipe",
    );
  }
}

function rewriteSdk(directory: string, change: (packageDirectory: string) => void) {
  pack(directory, [sdk]);
  const tarball = join(directory, "shell-sdk.tgz");
  execFileSync("tar", ["-xzf", tarball, "-C", directory]);
  change(join(directory, "package"));
  execFileSync("tar", ["-czf", tarball, "-C", directory, "package"]);
}

describe("release contract index", () => {
  let manifest: ReturnType<typeof releaseManifest>;
  beforeAll(() => {
    manifest = releaseManifest(root, source, names);
  });

  it("regenerates byte-identical indexes from independently packed artifacts for the same commit", () => {
    using temporary = tempDirectory("od-release-index-");
    const first = join(temporary.path, "first");
    const second = join(temporary.path, "second");
    mkdirSync(first);
    mkdirSync(second);
    pack(first, names);
    pack(second, names);
    const index = buildReleaseIndex(root, source, manifest, names, first);
    expect(json(buildReleaseIndex(root, source, manifest, names, second))).toBe(json(index));
    for (const name of names) {
      expect(findReleaseIndex(commit, index.packages[name]!.integrity, [index])).toEqual(index);
    }
    const integrity = index.packages[sdk]!.integrity;
    const noncanonical = join(temporary.path, "noncanonical.json");
    writeFileSync(noncanonical, JSON.stringify(index));
    expect(() =>
      execFileSync(
        process.execPath,
        ["scripts/contract-release.ts", "lookup", commit, integrity, noncanonical],
        { cwd: root, stdio: "pipe" },
      ),
    ).toThrow("noncanonical JSON bytes");
    expect(() => findReleaseIndex(commit, integrity, [index, index])).toThrow("found 2");
    expect(() => findReleaseIndex("HEAD", integrity, [index])).toThrow("full Git commit SHA");
    expect(() => findReleaseIndex(commit, "sha512-invalid", [index])).toThrow(
      "npm SHA-512 integrity",
    );
    const corruptedSource = structuredClone(index);
    corruptedSource.sourceIndexSha256 = "0".repeat(64);
    expect(() => findReleaseIndex(commit, integrity, [corruptedSource])).toThrow(
      "sourceIndexSha256",
    );
    const corruptedPackage = structuredClone(index);
    corruptedPackage.packages[sdk]!.tarballSha256 = "invalid";
    expect(() => findReleaseIndex(commit, integrity, [corruptedPackage])).toThrow(
      `invalid tarball identity for ${sdk}`,
    );
    expect(() => findReleaseIndex(commit, integrity, [{ ...index, extra: true }])).toThrow(
      "release index fields",
    );
    const drift = (change: (value: typeof index) => void, diagnostic: string) => {
      const changed = structuredClone(index);
      change(changed);
      changed.sourceIndexSha256 = sha256(json(changed.sourceIndex));
      const packages = Object.fromEntries(
        Object.entries(changed.packages).map(
          ([name, { tarball: _tar, integrity: _sri, tarballSha256: _hash, ...entry }]) => [
            name,
            entry,
          ],
        ),
      );
      changed.releaseManifestSha256 = sha256(
        json({ schema: 1, commit, sourceIndexSha256: changed.sourceIndexSha256, packages }),
      );
      expect(() => findReleaseIndex(commit, integrity, [changed])).toThrow(diagnostic);
    };
    drift((value) => {
      value.sourceIndex.producers[sdk]!.version = "9.9.9";
    }, "version");
    drift((value) => {
      Object.assign(value.sourceIndex, { extra: true });
    }, "invalid release index");
    drift((value) => {
      Object.assign(value.packages[sdk]!, { extra: true });
    }, "release manifest fields");
    drift((value) => {
      Reflect.deleteProperty(value.packages[sdk]!, "api");
    }, "release manifest fields");
    drift((value) => {
      value.packages[sdk]!.api = {};
    }, "release API");
    drift((value) => {
      delete value.packages[sdk]!.files.LICENSE;
    }, "missing release API or license");
    drift((value) => {
      value.packages[sdk]!.packageJson.exports = {};
    }, "exports");
    drift((value) => {
      value.packages[sdk]!.packageJson.dependencies = {};
    }, "dependencies");
    drift((value) => {
      value.packages[sdk]!.apiSnapshots = {};
    }, "API snapshots");
    drift((value) => {
      value.packages[sdk]!.files["schema/extra.json"] = "a".repeat(64);
      value.packages[sdk]!.api["schema/extra.json"] = "a".repeat(64);
    }, "release schemas");
    drift((value) => {
      value.sourceIndex.producers[sdk]!.schemas["outside/schema/x.json"] = "a".repeat(64);
    }, "invalid source schema path");
    drift((value) => {
      value.packages[sdk]!.files["dist/../outside"] = "a".repeat(64);
    }, "Invalid release hashes");
    drift((value) => {
      value.packages[sdk]!.files.LICENSE = "bad";
    }, "Invalid release hashes");
    const corrupted = structuredClone(index);
    corrupted.releaseManifestSha256 = "0".repeat(64);
    expect(() => findReleaseIndex(commit, index.packages[sdk]!.integrity, [corrupted])).toThrow(
      "releaseManifestSha256",
    );
    expect(() => findReleaseIndex(commit, `sha512-${"A".repeat(86)}==`, [index])).toThrow(
      "found 0",
    );
  }, 30_000);

  it("derives candidate receipt identity from reverified pack and index bytes", () => {
    using temporary = tempDirectory("od-candidate-receipt-");
    const shared = ["@opendesignai/contracts", sdk];
    const builtManifest = releaseManifest(root, source, shared);
    pack(temporary.path, shared);
    const index = buildReleaseIndex(root, source, builtManifest, shared, temporary.path);
    const time = "2026-12-09T00:00:00Z";
    const metadata = {
      deliveries: [{ nodeId: "example.contract", deliveryId: "fixture-1" }],
      sourceSystem: "github-actions",
      sourceRecordId: "12:1:34",
      sourceRef: {
        repo: "example/platform",
        workflow: ".github/workflows/candidate.yml",
        runId: 12,
        runAttempt: 1,
        jobId: 34,
      },
      occurredAt: time,
      mergeAt: time,
      mergedPr: 2,
      requiredCheckRunIds: [11],
      artifact: { id: 45, sha256: "a".repeat(64) },
    };
    const receipt = (details: unknown = metadata, stored: unknown = index) =>
      buildCandidateReceipt(root, source, builtManifest, stored, temporary.path, details);
    expect(receipt()).toMatchObject({
      kind: "candidate",
      nonpublishable: true,
      commit,
      sourceIndexSha256: index.sourceIndexSha256,
      releaseManifestSha256: index.releaseManifestSha256,
      releaseIndexSha256: sha256(json(index)),
      packages: Object.fromEntries(
        Object.entries(index.packages).map(([name, pkg]) => [
          name,
          { version: pkg.version, integrity: pkg.integrity, tarballSha256: pkg.tarballSha256 },
        ]),
      ),
    });
    const reordered = Object.fromEntries(Object.entries(metadata).toReversed());
    expect(json(receipt(reordered))).toBe(json(receipt()));
    const second = { nodeId: "example.other", deliveryId: "fixture-2" };
    expect(
      json(
        receipt({
          ...metadata,
          deliveries: [second, ...metadata.deliveries],
          requiredCheckRunIds: [12, 11],
        }),
      ),
    ).toBe(
      json(
        receipt({
          ...metadata,
          deliveries: [...metadata.deliveries, second],
          requiredCheckRunIds: [11, 12],
        }),
      ),
    );
    expect(() => receipt(metadata, Object.fromEntries(Object.entries(index).toReversed()))).toThrow(
      "noncanonical key order",
    );
    const badSource = structuredClone(source);
    badSource.index.producers[sdk]!.version = "9.9.9";
    expect(() =>
      buildCandidateReceipt(root, badSource, builtManifest, index, temporary.path, metadata),
    ).toThrow("candidate shared package version");
    badSource.index.producers[sdk]!.version = source.index.producers[sdk]!.version;
    badSource.index.producers[sdk]!.dependencies["@opendesignai/contracts"] = "9.9.9";
    expect(() =>
      buildCandidateReceipt(root, badSource, builtManifest, index, temporary.path, metadata),
    ).toThrow("candidate shell SDK contracts dependency");
    expect(() => receipt(metadata, { ...index, commit: "a".repeat(40) })).toThrow(
      "candidate contract-index.json → commit",
    );
    expect(() => receipt({ ...metadata, releaseIndexSha256: "a".repeat(64) })).toThrow(
      "pack-derived fields",
    );
    expect(() => receipt({ ...metadata, sourceRecordId: "12:2:34" })).toThrow("sourceRecordId");
    expect(() => receipt({ ...metadata, occurredAt: "2026-12-08T00:00:00Z" })).toThrow(
      "out of order",
    );
    expect(() => receipt({ ...metadata, ingestedAt: "2026-12-08T00:00:00Z" })).toThrow(
      "out of order",
    );
    expect(() => receipt({ ...metadata, occurredAt: "2026-12-09T00:00:00.1234Z" })).toThrow(
      "millisecond precision",
    );
    expect(() => receipt({ ...metadata, occurredAt: "2026-02-30T00:00:00Z" })).toThrow(
      "Invalid receipt timestamp",
    );
    expect(() =>
      receipt({
        ...metadata,
        deliveries: [...metadata.deliveries, { nodeId: "example.other", deliveryId: "fixture-1" }],
      }),
    ).toThrow("Duplicate deliveryId");
    rewriteSdk(temporary.path, (directory) =>
      appendFileSync(join(directory, "dist/index.js"), "\n// drift\n"),
    );
    expect(() => receipt()).toThrow("packed files → dist/index.js");
  }, 30_000);

  it.each([
    [["HEAD", "metadata.json"], "full Git commit SHA"],
    [[commit.slice(0, 12), "metadata.json"], "full Git commit SHA"],
    [[commit, "metadata.json", "extra"], "single candidate metadata file"],
  ] as const)("refuses ambiguous candidate CLI arguments %j", ([ref, ...args], diagnostic) => {
    expect(() =>
      execFileSync(
        process.execPath,
        ["scripts/contract-release.ts", "candidate", ref, "/tmp", ...args],
        { cwd: root, stdio: "pipe" },
      ),
    ).toThrow(diagnostic);
  });

  it("rejects changed runtime bytes against the build manifest", () => {
    using temporary = tempDirectory("od-release-index-");
    const expected = releaseManifest(root, source, [sdk]);
    rewriteSdk(temporary.path, (directory) =>
      appendFileSync(join(directory, "dist/index.js"), "\n// drift\n"),
    );
    expect(() => buildReleaseIndex(root, source, expected, [sdk], temporary.path)).toThrow(
      `${sdk}: packed files → dist/index.js`,
    );
  });

  it("rejects a mismatched release manifest API hash and a changed packed declaration", () => {
    using temporary = tempDirectory("od-release-index-");
    const expected = releaseManifest(root, source, [sdk]);
    const changed = structuredClone(expected);
    changed.packages[sdk]!.api["dist/index.d.ts"] = "0".repeat(64);
    pack(temporary.path, [sdk]);
    expect(() => buildReleaseIndex(root, source, changed, [sdk], temporary.path)).toThrow(
      `${sdk} → api → dist/index.d.ts`,
    );
    rewriteSdk(temporary.path, (directory) =>
      appendFileSync(join(directory, "dist/index.d.ts"), "\n// drift\n"),
    );
    expect(() => buildReleaseIndex(root, source, expected, [sdk], temporary.path)).toThrow(
      `${sdk}: release-manifest.json API → dist/index.d.ts`,
    );
  });

  it("rejects packed dependency edges that diverge from the producer graph", () => {
    using temporary = tempDirectory("od-release-index-");
    const expected = releaseManifest(root, source, [sdk]);
    rewriteSdk(temporary.path, (directory) => {
      const file = join(directory, "package.json");
      const pkg = JSON.parse(readFileSync(file, "utf8")) as {
        dependencies: Record<string, string>;
      };
      pkg.dependencies["@opendesignai/contracts"] = "0.0.0";
      writeFileSync(file, json(pkg));
    });
    expect(() => buildReleaseIndex(root, source, expected, [sdk], temporary.path)).toThrow(
      `${sdk}: package/package.json → producer graph dependencies → @opendesignai/contracts`,
    );
  });

  it("rejects release evidence generation for a different commit or a dirty checkout", () => {
    using temporary = tempDirectory("od-release-source-");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: temporary.path, stdio: "pipe" });
    const file = join(temporary.path, "input.txt");
    git("init", "-q");
    writeFileSync(file, "first");
    git("add", "input.txt");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "first",
    );
    const previous = repositoryCommit(temporary.path, "HEAD");
    writeFileSync(file, "second");
    expect(() => releaseSource(temporary.path, previous)).toThrow("Release checkout must be clean");
    git("add", "input.txt");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "second",
    );
    expect(() => releaseSource(temporary.path, previous)).toThrow(
      "Build checkout does not match release commit",
    );
  });

  it("rejects non-regular package members and directories outside the package prefix", () => {
    using temporary = tempDirectory("od-release-index-");
    const expected = releaseManifest(root, source, [sdk]);
    rewriteSdk(temporary.path, (directory) =>
      symlinkSync("index.js", join(directory, "dist/link.js")),
    );
    expect(() => buildReleaseIndex(root, source, expected, [sdk], temporary.path)).toThrow(
      "non-regular package member",
    );
    using other = tempDirectory("od-release-index-");
    rewriteSdk(other.path, () => {});
    mkdirSync(join(other.path, "unrelated"));
    execFileSync("tar", [
      "-czf",
      join(other.path, "shell-sdk.tgz"),
      "-C",
      other.path,
      "package",
      "unrelated",
    ]);
    expect(() => buildReleaseIndex(root, source, expected, [sdk], other.path)).toThrow(
      "invalid or duplicate tarball member unrelated/",
    );
    execFileSync("tar", [
      "-czf",
      join(other.path, "shell-sdk.tgz"),
      "-C",
      other.path,
      "package",
      "package/dist/index.js",
    ]);
    // GNU tar encodes the repeated member as a hard link; BSD tar emits duplicate entries.
    expect(() => buildReleaseIndex(root, source, expected, [sdk], other.path)).toThrow(
      /invalid or duplicate tarball member package\/dist\/index\.js|contains a non-regular package member/,
    );
  });
});
