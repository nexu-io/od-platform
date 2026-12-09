import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { json, sha256 } from "./contract-index.ts";

export function npmConsumptionFixture(root: string, name: string, version: string) {
  const packed = join(root, "package");
  mkdirSync(join(packed, "dist"), { recursive: true });
  writeFileSync(join(packed, "dist/index.d.ts"), "export declare const fixture: string;\n");
  writeFileSync(join(packed, "LICENSE"), "fixture license\n");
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
  const userconfig = join(root, "user.npmrc");
  const globalconfig = join(root, "global.npmrc");
  for (const path of [userconfig, globalconfig]) writeFileSync(path, "");
  const options = ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"];
  execFileSync(
    "npm",
    [
      ...options,
      "--userconfig",
      userconfig,
      "--globalconfig",
      globalconfig,
      "--cache",
      join(root, "cache"),
    ],
    { cwd: consumer, stdio: "pipe", env: { PATH: dirname(process.execPath), HOME: root } },
  );
  return { consumer, approved, tarball };
}
