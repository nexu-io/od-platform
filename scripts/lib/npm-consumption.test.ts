import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { json, sha256 } from "./contract-index.ts";
import { npmConsumptionFixture } from "./npm-consumption-fixture.ts";
import { verifyNpmConsumption } from "./npm-consumption.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const version = "1.0.0";
const lockPath = `node_modules/${name}`;

function fixture(root: string) {
  const { consumer, approved, tarball } = npmConsumptionFixture(root, name, version);
  const lockfile = join(consumer, "package-lock.json");
  const edit = (change: (lock: { packages: Record<string, Record<string, unknown>> }) => void) => {
    const lock = JSON.parse(readFileSync(lockfile, "utf8")) as {
      packages: Record<string, Record<string, unknown>>;
    };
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
