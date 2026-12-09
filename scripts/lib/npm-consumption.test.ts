import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { json, sha256 } from "./contract-index.ts";
import { verifyNpmConsumption } from "./npm-consumption.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const version = "1.0.0";
const lockPath = `node_modules/${name}`;

function fixture(root: string) {
  const packed = join(root, "package");
  mkdirSync(packed);
  writeFileSync(
    join(packed, "package.json"),
    json({ name, version, exports: { "./package.json": "./package.json" } }),
  );
  const tarball = join(root, "contracts.tgz");
  execFileSync("env", ["COPYFILE_DISABLE=1", "tar", "-czf", tarball, "-C", root, "package"]);
  const bytes = readFileSync(tarball);
  const approved = {
    version,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    tarballSha256: sha256(bytes),
  };
  const consumer = join(root, "consumer");
  mkdirSync(consumer);
  writeFileSync(
    join(consumer, "package.json"),
    json({
      name: "fixture-consumer",
      version: "1.0.0",
      private: true,
      devDependencies: { [name]: "file:../contracts.tgz" },
    }),
  );
  execFileSync(
    "bash",
    ["-e", "-c", "npm install --offline --ignore-scripts --no-audit --no-fund"],
    { cwd: consumer, stdio: "pipe" },
  );
  const lockfile = join(consumer, "package-lock.json");
  const edit = (change: (lock: { packages: Record<string, Record<string, unknown>> }) => void) => {
    const lock = JSON.parse(readFileSync(lockfile, "utf8")) as {
      packages: Record<string, Record<string, unknown>>;
    };
    change(lock);
    writeFileSync(lockfile, json(lock));
  };
  const pin = (spec: string) => {
    const path = join(consumer, "package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, json({ ...manifest, devDependencies: { [name]: spec } }));
  };
  return {
    pin,
    consumer,
    lockfile,
    approved,
    edit,
    verify: (mode: unknown = "candidate") =>
      verifyNpmConsumption(consumer, name, approved, mode, tarball),
  };
}

describe("npm packed dependency resolution evidence", () => {
  it("verifies a real isolated local tarball npm installation and lockfile", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, lockfile, approved } = fixture(temporary.path);
    expect(verify()).toMatchObject({
      lockfileSha256: sha256(readFileSync(lockfile)),
      resolvedIntegrity: approved.integrity,
      installedFilesSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  }, 30_000);
  it("rejects semver resolution for a nonpublishable candidate", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit, pin } = fixture(temporary.path);
    pin("^1.0.0");
    edit((lock) => {
      lock.packages[""]!.devDependencies = { [name]: "^1.0.0" };
    });
    expect(() => verify()).toThrow("exact local tarball");
  }, 30_000);
  it("rejects a stale lockfile root package pin", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, pin } = fixture(temporary.path);
    pin("^1.0.0");
    expect(() => verify()).toThrow("locked root package pin");
  }, 30_000);
  it("rejects lockfile integrity drift even if the installed package remains unchanged", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit } = fixture(temporary.path);
    edit((lock) => {
      lock.packages[lockPath]!.integrity = "sha512-drift";
    });
    expect(() => verify()).toThrow("locked dependency integrity");
  }, 30_000);
  it("rejects installed drift after correct lock resolution", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, consumer } = fixture(temporary.path);
    const path = join(consumer, lockPath, "package.json");
    const original = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, json({ ...original, description: "drift" }));
    expect(() => verify()).toThrow("installed dependency package.json");
  }, 30_000);
  it("distinguishes exact published pin and registry path from a candidate file", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit, pin } = fixture(temporary.path);
    expect(() => verify("published")).toThrow("exact published package pin");
    pin(version);
    edit((lock) => {
      lock.packages[""]!.devDependencies = { [name]: version };
      lock.packages[lockPath]!.resolved =
        `https://registry.npmjs.org/${name}/-/contracts-${version}.tgz`;
    });
    expect(verify("published").resolvedIntegrity).toMatch(/^sha512-/);
    edit((lock) => {
      lock.packages[lockPath]!.resolved = "https://example.invalid/contracts.tgz";
    });
    expect(() => verify("published")).toThrow("exact published npm tarball URL");
  }, 30_000);
});
