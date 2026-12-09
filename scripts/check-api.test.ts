import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";

it("fails before rendering snapshots when the source path is missing or is a file", () => {
  using workspace = tempDirectory("check-api-");
  const contracts = join(workspace.path, "packages/contracts");
  mkdirSync(join(contracts, "dist"), { recursive: true });
  for (const pkg of ["contracts", "shell-sdk"]) {
    const directory = join(workspace.path, "packages", pkg);
    mkdirSync(directory, { recursive: true });
    cpSync(
      new URL(`../packages/${pkg}/package.json`, import.meta.url),
      join(directory, "package.json"),
    );
  }
  writeFileSync(join(contracts, "dist/index.d.ts"), "export declare const example: string;\n");
  const script = fileURLToPath(new URL("./check-api.ts", import.meta.url));
  const checkApi = () =>
    spawnSync(process.execPath, [script], { cwd: workspace.path, encoding: "utf8" });

  const missing = checkApi();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toMatch(/ENOENT.*packages\/contracts\/src/);

  writeFileSync(join(contracts, "src"), "");
  const file = checkApi();
  expect(file.status).toBe(1);
  expect(file.stderr).toContain("packages/contracts/src is not a directory");
});

it("reports an unknown explicit base as a failed API comparison", () => {
  const script = fileURLToPath(new URL("./check-api.ts", import.meta.url));
  const base = "refs/heads/check-api-missing-base";
  const result = spawnSync(process.execPath, [script, "--base", base], { encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`API base check failed: base commit ${base} not found`);
});

it("reports invalid CLI arguments before reading package manifests", () => {
  using workspace = tempDirectory("check-api-args-");
  const script = fileURLToPath(new URL("./check-api.ts", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--unknown"], {
    cwd: workspace.path,
    encoding: "utf8",
  });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("usage:");
});
