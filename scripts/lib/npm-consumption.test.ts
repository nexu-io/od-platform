import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { json, sha256 } from "./contract-index.ts";
import { npmConsumptionFixture } from "./npm-consumption-fixture.ts";
import { verifyNpmConsumption } from "./npm-consumption.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const version = "1.0.0";
const lockPath = `node_modules/${name}`;
type Lock = { lockfileVersion: number; packages: Record<string, Record<string, unknown>> };

function fixture(root: string) {
  const { consumer, approved, tarball } = npmConsumptionFixture(root, name, version);
  const lockfile = join(consumer, "package-lock.json");
  const edit = (change: (lock: Lock) => void) => {
    const lock = JSON.parse(readFileSync(lockfile, "utf8")) as Lock;
    change(lock);
    writeFileSync(lockfile, json(lock));
  };
  const editManifest = (change: (manifest: Record<string, unknown>) => void) => {
    const path = join(consumer, "package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    change(manifest);
    writeFileSync(path, json(manifest));
  };
  const pin = (spec: string) =>
    editManifest((manifest) => {
      manifest.devDependencies = { [name]: spec };
    });
  return {
    tarball,
    pin,
    consumer,
    lockfile,
    approved,
    edit,
    editManifest,
    verify: (mode: unknown = "candidate") =>
      verifyNpmConsumption(consumer, name, approved, mode, tarball),
  };
}

function migrate(manifest: Record<string, unknown>) {
  manifest.dependencies = manifest.devDependencies;
  delete manifest.devDependencies;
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
  it("rejects dependency category drift", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit, editManifest } = fixture(temporary.path);
    editManifest(migrate);
    expect(verify).toThrow("locked root package pin");
    edit((lock) => migrate(lock.packages[""]!));
    expect(verify).toThrow("direct package metadata");
    edit((lock) => {
      delete lock.packages[lockPath]!.dev;
    });
    expect(verify()).toHaveProperty("resolvedIntegrity");
  }, 30_000);
  it.each(["manifest", "lockfile"])(
    "rejects conflicting %s resolution fields",
    (side) => {
      using temporary = tempDirectory("od-npm-consumption-");
      const { verify, edit, editManifest } = fixture(temporary.path);
      const update =
        side === "manifest"
          ? editManifest
          : (change: (manifest: Record<string, unknown>) => void) =>
              edit((lock) => change(lock.packages[""]!));
      update((manifest) => {
        manifest.optionalDependencies = { [name]: "2.0.0" };
      });
      expect(verify).toThrow("Optional contract dependencies");
      update((manifest) => {
        delete manifest.optionalDependencies;
        manifest.overrides = { [name]: "2.0.0" };
      });
      expect(verify).toThrow("Dependency overrides");
      update((manifest) => {
        delete manifest.overrides;
        manifest.name = name;
      });
      expect(verify).toThrow("self-reference");
    },
    30_000,
  );
  it("rejects conflicting lock metadata and shrinkwrap precedence", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit, consumer } = fixture(temporary.path);
    const flags = ["link", "inBundle", "extraneous", "optional", "devOptional", "peer", "name"];
    for (const key of flags) {
      edit((lock) => {
        lock.packages[lockPath]![key] = key === "name" ? "fixture-alias" : true;
      });
      expect(verify).toThrow("direct package metadata");
      edit((lock) => {
        delete lock.packages[lockPath]![key];
      });
    }
    writeFileSync(join(consumer, "npm-shrinkwrap.json"), "{}");
    expect(verify).toThrow("takes precedence");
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
  it("rejects workspace package links and a different candidate file", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { consumer, edit, verify, tarball } = fixture(temporary.path);
    const alternate = join(temporary.path, "alternate.tgz");
    writeFileSync(alternate, readFileSync(tarball));
    edit((lock) => {
      lock.packages[lockPath]!.resolved = "file:../alternate.tgz";
    });
    expect(() => verify()).toThrow("locked candidate tarball");
    edit((lock) => {
      lock.packages[lockPath]!.resolved = "file:../contracts.tgz";
    });
    const installed = join(consumer, lockPath);
    rmSync(installed, { recursive: true });
    symlinkSync(join(temporary.path, "package"), installed);
    expect(() => verify()).toThrow("direct installed dependency");
  }, 30_000);
  it("checks CLI canonical approval and actual lock measurements", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { consumer, approved, tarball, verify } = fixture(temporary.path);
    const path = join(temporary.path, "approved.json");
    writeFileSync(path, json(approved));
    const args = ["scripts/check-npm-consumption.ts", consumer, name, path, "candidate", tarball];
    expect(JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" }))).toEqual(
      verify(),
    );
    expect(() => execFileSync(process.execPath, [...args, "extra"], { stdio: "pipe" })).toThrow(
      "Usage:",
    );
    writeFileSync(path, JSON.stringify(approved));
    expect(() => execFileSync(process.execPath, args, { stdio: "pipe" })).toThrow(
      "Noncanonical approved package identity",
    );
  }, 30_000);
  it("rejects duplicate dependency categories and self-reference in either manifest", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit, editManifest } = fixture(temporary.path);
    for (const update of [
      editManifest,
      (change: (manifest: Record<string, unknown>) => void) =>
        edit((lock) => change(lock.packages[""]!)),
    ]) {
      update((manifest) => {
        manifest.dependencies = manifest.devDependencies;
      });
      expect(verify).toThrow("one direct package specifier");
      update((manifest) => {
        delete manifest.dependencies;
        manifest.name = name;
      });
      expect(verify).toThrow("self-reference");
      update((manifest) => {
        manifest.name = "fixture-consumer";
      });
    }
    expect(verify()).toHaveProperty("installedFilesSha256");
  }, 30_000);
  it("checks supported lock versions, producer mode, name and resolved version", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, edit, consumer, approved, tarball } = fixture(temporary.path);
    expect(() => verify("unknown")).toThrow("Unknown package producer mode");
    expect(() => verifyNpmConsumption(consumer, "fixture", approved, "candidate", tarball)).toThrow(
      "Invalid producer package name",
    );
    edit((lock) => {
      lock.lockfileVersion = 2;
    });
    expect(verify()).toHaveProperty("resolvedIntegrity");
    edit((lock) => {
      lock.lockfileVersion = 1;
    });
    expect(verify).toThrow("npm v2/v3");
    edit((lock) => {
      lock.lockfileVersion = 3;
      lock.packages[lockPath]!.version = "2.0.0";
    });
    expect(verify).toThrow("locked dependency version");
    edit((lock) => {
      lock.packages[lockPath]!.version = version;
      lock.packages[lockPath]!.resolved = "https://registry.npmjs.org/fixture.tgz";
    });
    expect(verify).toThrow("exact local tarball");
  }, 30_000);
  it("resolves a real root alias but refuses parent-hoisted installs", () => {
    using temporary = tempDirectory("od-npm-consumption-");
    const { verify, consumer, approved, tarball } = fixture(temporary.path);
    const alias = join(temporary.path, "consumer-alias");
    symlinkSync(consumer, alias);
    expect(verifyNpmConsumption(alias, name, approved, "candidate", tarball)).toEqual(verify());
    renameSync(join(consumer, "node_modules"), join(temporary.path, "node_modules"));
    expect(verify).toThrow("direct installed dependency");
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
    const url = `https://registry.npmjs.org/${name}/-/contracts-${version}.tgz`;
    for (const resolved of [
      "https://example.invalid/contracts.tgz",
      url + "?",
      url + "#",
      url.replace("https://", "https://fixture@"),
      url.replace("/-/", "/extra/../-/"),
      url.replace("@", "%40"),
      url.replace("/-/", "\\-/"),
    ]) {
      edit((lock) => {
        lock.packages[lockPath]!.resolved = resolved;
      });
      expect(() => verify("published")).toThrow("exact published npm tarball URL");
    }
    pin("^1.0.0");
    edit((lock) => {
      lock.packages[""]!.devDependencies = { [name]: "^1.0.0" };
    });
    expect(() => verify("published")).toThrow("exact published package pin");
  }, 30_000);
});
