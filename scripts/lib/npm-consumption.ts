import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex, sha256 } from "./contract-index.ts";
import { verifyInstalledContract } from "./installed-contract.ts";

function record(value: unknown, label: string) {
  if (!isRecord(value)) throw new Error(`Missing or invalid ${label}`);
  return value;
}

function directSpec(project: Record<string, unknown>, name: string) {
  const optional = project.optionalDependencies;
  if (isRecord(optional) && Object.hasOwn(optional, name))
    throw new Error("Optional contract dependencies are not supported");
  if (project.overrides !== undefined)
    throw new Error("Dependency overrides are outside direct npm evidence scope");
  const specs = ["dependencies", "devDependencies"].flatMap((field) => {
    const values = project[field];
    return isRecord(values) && Object.hasOwn(values, name) ? [{ field, spec: values[name] }] : [];
  });
  if (specs.length !== 1 || typeof specs[0]!.spec !== "string")
    throw new Error("Expected one direct package specifier");
  return specs[0]!;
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
  const expected = `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
  if (spec !== expected) throw new Error("Expected exact published npm tarball URL");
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
  if (lstatSync(join(root, "npm-shrinkwrap.json"), { throwIfNoEntry: false }))
    throw new Error("npm-shrinkwrap.json takes precedence over package-lock.json");
  const actual = record(
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as unknown,
    "consumer manifest",
  );
  if (actual.name === name) throw new Error("Consumer must not self-reference the producer");
  const manifest = createRequire(join(root, "package.json")).resolve(`${name}/package.json`);
  const installed = dirname(realpathSync(manifest));
  const installedPath = relative(root, installed).split(sep).join("/");
  if (installedPath !== `node_modules/${name}`)
    throw new Error("Expected a direct installed dependency, not a workspace link");
  const bytes = readFileSync(join(root, "package-lock.json"));
  const lock = record(JSON.parse(bytes.toString()) as unknown, "npm package-lock");
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3)
    throw new Error("Expected an npm v2/v3 package-lock");
  const packages = record(lock.packages, "npm lockfile packages");
  const project = record(packages[""], "npm lockfile root");
  if (project.name === name) throw new Error("Consumer must not self-reference the producer");
  const pin = directSpec(project, name);
  assertIndex(directSpec(actual, name), pin, "locked root package pin");
  const { spec } = pin;
  const locked = record(packages[installedPath], "resolved locked dependency");
  const flags = ["link", "inBundle", "extraneous", "optional", "devOptional", "peer"];
  if (pin.field === "dependencies") flags.push("dev");
  if (
    (locked.name !== undefined && locked.name !== name) ||
    flags.some((key) => locked[key] !== undefined && locked[key] !== false)
  )
    throw new Error(
      "Expected direct package metadata, not an alias, link, bundle or extraneous entry",
    );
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
