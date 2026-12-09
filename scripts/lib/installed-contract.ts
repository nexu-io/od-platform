import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex, json, sha256 } from "./contract-index.ts";
import { inspectPackedPackage } from "./contract-release.ts";

function inventory(root: string, directory = ""): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    if (!directory && entry.name === "node_modules") {
      if (!entry.isDirectory())
        throw new Error("Expected a real package manager node_modules directory");
      return [];
    }
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) return inventory(root, path);
    if (!entry.isFile()) throw new Error(`Non-regular installed package file: ${path}`);
    return [path];
  });
}

export function verifyInstalledContract(
  name: string,
  approvedPackage: unknown,
  tarball: string,
  installedDirectory: string,
) {
  if (!/^@opendesignai\/[a-z0-9-]+$/.test(name)) throw new Error("Invalid packed dependency name");
  if (
    !isRecord(approvedPackage) ||
    typeof approvedPackage.version !== "string" ||
    !approvedPackage.version ||
    typeof approvedPackage.integrity !== "string" ||
    typeof approvedPackage.tarballSha256 !== "string"
  )
    throw new Error("Invalid approved packed dependency identity");
  const packed = inspectPackedPackage(tarball, name);
  if (typeof packed.manifest.version !== "string" || !packed.manifest.version)
    throw new Error("Invalid packed dependency version");
  assertIndex(name, packed.manifest.name, "packed dependency name");
  assertIndex(
    approvedPackage,
    {
      version: packed.manifest.version,
      integrity: packed.integrity,
      tarballSha256: packed.tarballSha256,
    },
    "approved packed dependency",
  );
  const expected: Record<string, string> = {
    ...packed.files,
    "package.json": packed.packageJsonSha256,
  };
  const root = realpathSync(installedDirectory);
  const paths = inventory(root).toSorted();
  assertIndex(Object.keys(expected).toSorted(), paths, "installed dependency file set");
  const files = paths.map((path) => {
    const file = join(root, path);
    if (realpathSync(file) !== file)
      throw new Error(`Installed package path is not regular: ${path}`);
    const hash = sha256(readFileSync(file));
    assertIndex(expected[path], hash, `installed dependency ${path}`);
    return [path, hash];
  });
  return sha256(json(files));
}
