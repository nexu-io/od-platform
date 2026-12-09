import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex, sha256 } from "./contract-index.ts";
import { verifyInstalledContract } from "./installed-contract.ts";

function record(value: unknown, label: string) {
  if (!isRecord(value)) throw new Error(`Missing or invalid ${label}`);
  return value;
}

function directSpec(project: Record<string, unknown>, name: string) {
  const specs = ["dependencies", "devDependencies"].flatMap((field) => {
    const values = project[field];
    return isRecord(values) && Object.hasOwn(values, name) ? [values[name]] : [];
  });
  if (specs.length !== 1 || typeof specs[0] !== "string")
    throw new Error("Expected one direct package specifier");
  return specs[0];
}

function checkFileSpec(root: string, spec: unknown, tarball: string) {
  if (typeof spec !== "string" || !spec.startsWith("file:"))
    throw new Error("Candidate dependency must use an exact local tarball file");
  assertIndex(
    realpathSync(tarball),
    realpathSync(resolve(root, spec.slice(5))),
    "locked candidate tarball",
  );
}

function checkRegistrySpec(name: string, version: string, spec: unknown) {
  if (typeof spec !== "string") throw new Error("Missing npm tarball URL");
  const url = new URL(spec);
  if (
    url.origin !== "https://registry.npmjs.org" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    decodeURIComponent(url.pathname) !== `/${name}/-/${name.split("/").at(-1)}-${version}.tgz`
  )
    throw new Error("Expected exact published npm tarball URL");
}

export function verifyNpmConsumption(
  consumerRoot: string,
  name: string,
  approvedPackage: unknown,
  mode: unknown,
  tarball: string,
) {
  if (!/^@opendesignai\/[a-z0-9-]+$/.test(name)) throw new Error("Invalid producer package name");
  const approved = record(approvedPackage, "approved package");
  if (typeof approved.version !== "string" || typeof approved.integrity !== "string")
    throw new Error("Missing approved package identity");
  const root = realpathSync(consumerRoot);
  const manifest = createRequire(join(root, "package.json")).resolve(`${name}/package.json`);
  const installed = dirname(realpathSync(manifest));
  const installedPath = relative(root, installed);
  if (!installedPath.startsWith("node_modules/") || installedPath !== `node_modules/${name}`)
    throw new Error("Expected a direct installed dependency, not a workspace link");
  const bytes = readFileSync(join(root, "package-lock.json"));
  const lock = record(JSON.parse(bytes.toString()) as unknown, "npm package-lock");
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3)
    throw new Error("Expected an npm v2/v3 package-lock");
  const packages = record(lock.packages, "npm lockfile packages");
  const project = record(packages[""], "npm lockfile root");
  const spec = directSpec(project, name);
  const actual = record(
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as unknown,
    "consumer manifest",
  );
  assertIndex(directSpec(actual, name), spec, "locked root package pin");
  const locked = record(packages[installedPath], "resolved locked dependency");
  assertIndex(approved.version, locked.version, "locked dependency version");
  assertIndex(approved.integrity, locked.integrity, "locked dependency integrity");
  if (mode === "candidate") {
    checkFileSpec(root, spec, tarball);
    checkFileSpec(root, locked.resolved, tarball);
  } else if (mode === "published") {
    assertIndex(approved.version, spec, "exact published package pin");
    checkRegistrySpec(name, approved.version, locked.resolved);
  } else throw new Error("Unknown package producer mode");

  return {
    lockfileSha256: sha256(bytes),
    resolvedIntegrity: approved.integrity,
    installedFilesSha256: verifyInstalledContract(name, approved, tarball, installed),
  };
}
