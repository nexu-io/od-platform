import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { json, sha256 } from "./contract-index.ts";
import { verifyInstalledContract } from "./installed-contract.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const version = "1.0.0";
const files = {
  "package.json": json({ name, version, exports: { ".": "./dist/index.js" } }),
  "dist/index.js": "export const marker = 1;",
  "dist/index.d.ts": "export declare const marker: number;",
  "schema/fixture.json": '{"type":"object"}',
};

function fixture(root: string) {
  for (const [file, bytes] of Object.entries(files)) {
    const path = join(root, "package", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  const tarball = join(root, "contracts.tgz");
  execFileSync("env", ["COPYFILE_DISABLE=1", "tar", "-czf", tarball, "-C", root, "package"]);
  const installedRoot = join(root, "installed");
  mkdirSync(installedRoot);
  execFileSync("tar", ["-xzf", tarball, "-C", installedRoot]);
  const bytes = readFileSync(tarball);
  const approved = {
    version,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    tarballSha256: sha256(bytes),
  };
  const installed = join(installedRoot, "package");
  return {
    tarball,
    installed,
    approved,
    verify: (identity: unknown = approved) =>
      verifyInstalledContract(name, identity, tarball, installed),
  };
}

describe("actual installed contract evidence", () => {
  it("hashes the exact sorted installed file inventory, including package.json", () => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, verify } = fixture(temporary.path);
    mkdirSync(join(installed, "node_modules"));
    writeFileSync(join(installed, "node_modules", "ignored"), "dependency manager files");
    const expected = sha256(
      json(
        Object.keys(files)
          .toSorted()
          .map((file) => [file, sha256(files[file as keyof typeof files])]),
      ),
    );
    expect(verify()).toBe(expected);
  });
  it.each(["package.json", "dist/index.js", "schema/fixture.json"])(
    "rejects changed installed %s",
    (file) => {
      using temporary = tempDirectory("od-installed-contract-");
      const { installed, verify } = fixture(temporary.path);
      writeFileSync(join(installed, file), "drift");
      expect(() => verify()).toThrow(`installed dependency ${file}`);
    },
  );
  it("rejects installed extra files, symlinks and wrong approved pack identity", () => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, approved, verify } = fixture(temporary.path);
    expect(() => verify({ ...approved, version: "2.0.0" })).toThrow("approved packed dependency");
    expect(() => verify({ ...approved, integrity: "sha512-drift" })).toThrow(
      "approved packed dependency",
    );
    symlinkSync("package.json", join(installed, "link"));
    expect(() => verify()).toThrow("Non-regular installed package file");
  });
  it.each(["file", "symlink"])("rejects a %s named node_modules", (kind) => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, verify } = fixture(temporary.path);
    const path = join(installed, "node_modules");
    if (kind === "file") writeFileSync(path, "not a dependency directory");
    else symlinkSync("dist", path);
    expect(() => verify()).toThrow("real package manager node_modules directory");
  });
  it("rejects missing files, format-only package drift and wrong pack/name identity", () => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, approved, tarball, verify } = fixture(temporary.path);
    expect(() => verify({ ...approved, tarballSha256: "a".repeat(64) })).toThrow(
      "approved packed dependency",
    );
    expect(() => verify({})).toThrow("Invalid approved packed dependency identity");
    expect(() =>
      verifyInstalledContract("@opendesignai/shell-sdk", approved, tarball, installed),
    ).toThrow("packed dependency name");
    const manifest = join(installed, "package.json");
    writeFileSync(manifest, JSON.stringify(JSON.parse(files["package.json"])));
    expect(() => verify()).toThrow("installed dependency package.json");
    writeFileSync(manifest, files["package.json"]);
    rmSync(join(installed, "dist/index.js"));
    expect(() => verify()).toThrow("installed dependency file set");
  });
  it.each(["dist/index.js", "schema"])("rejects a symlink replacing %s", (file) => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, verify } = fixture(temporary.path);
    const path = join(installed, file);
    rmSync(path, { recursive: true });
    symlinkSync(join(temporary.path, "package", file), path);
    expect(() => verify()).toThrow("Non-regular installed package file");
  });
  it("checks the CLI and resolved package root while leaving dependency resolution to callers", () => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, approved, tarball, verify } = fixture(temporary.path);
    const linked = join(temporary.path, "linked");
    symlinkSync(installed, linked);
    expect(verifyInstalledContract(name, approved, tarball, linked)).toBe(verify());
    const approval = join(temporary.path, "approved.json");
    writeFileSync(approval, json(approved));
    const args = ["scripts/check-installed-contract.ts", name, approval, tarball, linked];
    expect(execFileSync(process.execPath, args, { encoding: "utf8" }).trim()).toBe(verify());
    expect(() => execFileSync(process.execPath, [...args, "extra"], { stdio: "pipe" })).toThrow(
      "Usage:",
    );
    writeFileSync(approval, JSON.stringify(approved));
    expect(() => execFileSync(process.execPath, args, { stdio: "pipe" })).toThrow(
      "Noncanonical approved package identity",
    );
  });
  it("rejects extra installed bytes outside dependency directories", () => {
    using temporary = tempDirectory("od-installed-contract-");
    const { installed, verify } = fixture(temporary.path);
    writeFileSync(join(installed, "unexpected"), "extra");
    expect(() => verify()).toThrow("installed dependency file set");
  });
});
