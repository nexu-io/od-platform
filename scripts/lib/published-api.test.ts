import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { buildGatewayInventory } from "../build-gateway-inventory.ts";
import { fileSha256 } from "./gateway-inventory.ts";
import { tempDirectory } from "./temp-directory.ts";

afterEach(() => vi.unstubAllEnvs());

const script = resolve(import.meta.dirname, "../check-api.ts");
const declaration =
  "export interface Input { required: string; }\nexport declare function call(input: Input): string;\n";
const packages = [
  ["contracts", "testing"],
  ["shell-sdk", "react"],
] as const;

function fixture(root: string) {
  const bin = join(root, "bin");
  const baseline = join(root, "baseline");
  mkdirSync(bin);
  mkdirSync(baseline);
  cpSync(resolve(import.meta.dirname, "../../.oxfmtrc.json"), join(root, ".oxfmtrc.json"));
  for (const [name, entry] of packages) {
    const directory = join(root, "packages", name);
    mkdirSync(join(directory, "dist"), { recursive: true });
    mkdirSync(join(directory, "src", entry), { recursive: true });
    const exports = Object.fromEntries(
      [".", `./${entry}`].map((key) => [
        key,
        { types: `./dist/${key === "." ? "index" : entry}.d.ts` },
      ]),
    );
    if (name === "contracts") {
      mkdirSync(join(directory, "schema"));
      writeFileSync(
        join(directory, "schema/product-manifest.v1.json"),
        JSON.stringify({
          type: "object",
          required: ["name"],
          properties: { name: { type: "string" } },
        }),
      );
    }
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ name: `@opendesignai/${name}`, version: "0.1.0-alpha.1", exports }),
    );
    writeFileSync(join(directory, "dist/index.d.ts"), declaration);
    writeFileSync(join(directory, `dist/${entry}.d.ts`), "export type Other = string;\n");
    const stage = join(baseline, name);
    cpSync(directory, join(stage, "package"), { recursive: true });
    execFileSync("tar", ["-czf", join(baseline, `${name}.tgz`), "-C", stage, "package"]);
  }
  const record = join(baseline, "record.json");
  writeFileSync(
    record,
    JSON.stringify({
      versions: ["0.1.0-alpha.1", "0.1.0-alpha.0"],
      time: { "0.1.0-alpha.0": "2026-01-01", "0.1.0-alpha.1": "2026-01-02" },
    }),
  );
  writeFileSync(
    join(bin, "npm"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const [command, spec] = process.argv.slice(2);
if (command === "view") {
  process.stdout.write(fs.readFileSync(${JSON.stringify(record)}, "utf8"));
} else if (command === "pack" && spec.endsWith("@0.1.0-alpha.1")) {
  const name = spec.split("/")[1].split("@")[0];
  const filename = name + ".tgz";
  fs.copyFileSync(path.join(${JSON.stringify(baseline)}, filename), filename);
  console.log(JSON.stringify([{ name: "@opendesignai/" + name, version: "0.1.0-alpha.1", filename }]));
} else {
  process.exit(1);
}
`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
  const check = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: "utf8",
    });
  return { check, record };
}

it.each([
  ["removed export", "export declare function call(input: Input): string;", "", "call"],
  ["changed required property", "required: string;", "required: number;", "required"],
  ["added required property", "required: string;", "required: string;\n  added: number;", "added"],
  ["changed return type", "): string;", "): number;", "call"],
])("rejects a %s against npm even after updating the snapshots", (_, before, after, changed) => {
  using workspace = tempDirectory("published-api-");
  const { check } = fixture(workspace.path);
  const initial = check("--update");
  expect(initial.status).toBe(0);
  const dir = join(workspace.path, "packages/shell-sdk");
  const current = join(dir, "dist/index.d.ts");
  const snapshot = join(dir, "api/shell-sdk.api.d.ts");
  writeFileSync(current, declaration.replace(before, after));
  writeFileSync(snapshot, readFileSync(snapshot, "utf8").replace(before, after).trimEnd() + "\n");
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("API matches the snapshots (5 files).");
  expect(result.stderr).toContain(
    "API published baseline check failed against @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
  expect(result.stderr).toContain(changed);
  const update = check("--update");
  expect(update.status).toBe(1);
  expect(update.stderr).toContain("Not writing the API snapshots");
});

it("allows an optional property and refuses a missing npm publication record", () => {
  using workspace = tempDirectory("published-api-");
  const { check, record } = fixture(workspace.path);
  writeFileSync(
    join(workspace.path, "packages/shell-sdk/dist/index.d.ts"),
    declaration.replace("required: string;", "required: string; optional?: number;"),
  );
  const allowed = check("--update");
  expect(allowed.status).toBe(0);
  writeFileSync(record, '{"versions":[],"time":{}}');
  const missing = check();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("No published version record for @opendesignai/contracts");
});

it("fails closed when a published SDK record has no retrievable tarball", () => {
  using workspace = tempDirectory("published-api-");
  const { check } = fixture(workspace.path);
  expect(check("--update").status).toBe(0);
  rmSync(join(workspace.path, "baseline/shell-sdk.tgz"));
  const missing = check();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain(
    "Cannot retrieve published tarball for @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

it("checks published package exports and manifest schema constraints", () => {
  using workspace = tempDirectory("published-api-");
  const { check } = fixture(workspace.path);
  const initial = check("--update");
  expect(initial.status).toBe(0);
  const contracts = join(workspace.path, "packages/contracts");
  const schema = join(contracts, "schema/product-manifest.v1.json");
  const optional = {
    type: "object",
    required: ["name"],
    properties: { name: { type: "string" }, title: { type: "string" } },
  };
  writeFileSync(schema, JSON.stringify(optional));
  expect(check().status).toBe(0);
  writeFileSync(schema, JSON.stringify({ ...optional, required: ["name", "title"] }));
  const breaking = check();
  expect(breaking.status).toBe(1);
  expect(breaking.stderr).toContain("Changed schema at schema/product-manifest.v1.json.required");
  writeFileSync(schema, JSON.stringify(optional));
  const path = join(contracts, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8")) as { exports: Record<string, unknown> };
  delete pkg.exports["./testing"];
  writeFileSync(path, JSON.stringify(pkg));
  const removed = check();
  expect(removed.status).toBe(1);
  expect(removed.stderr).toContain("changed or removed package export ./testing");
});

it("uses the previous published tarball even when the candidate has a newer version", () => {
  using workspace = tempDirectory("published-api-");
  const { check } = fixture(workspace.path);
  for (const [name] of packages) {
    const path = join(workspace.path, "packages", name, "package.json");
    writeFileSync(path, readFileSync(path, "utf8").replace("0.1.0-alpha.1", "0.1.0-alpha.2"));
  }
  const result = check("--update");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "no breaking changes against @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

it("emits SDK snapshot identity, real source and reproducible report evidence in the gateway inventory", () => {
  using workspace = tempDirectory("published-api-");
  const { check } = fixture(workspace.path);
  const initial = check("--update");
  expect(initial.status).toBe(0);
  const shell = join(workspace.path, "shell");
  mkdirSync(join(shell, "assets"), { recursive: true });
  writeFileSync(join(shell, "index.html"), "<html></html>");
  writeFileSync(join(shell, "assets/index-AbCdEfGh.js"), "export {};");
  const inventory = buildGatewayInventory(workspace.path, shell);
  expect(inventory.shellSdk).toEqual({
    version: "0.1.0-alpha.1",
    npmSource: "workspace:packages/shell-sdk",
    snapshots: Object.fromEntries(
      ["shell-sdk-react.api.d.ts", "shell-sdk.api.d.ts"].map((name) => [
        name,
        fileSha256(join(workspace.path, "packages/shell-sdk/api", name)),
      ]),
    ),
  });
  expect(inventory.contractReport).toBe(
    `sha256:${createHash("sha256").update(JSON.stringify(inventory.contractReportEvidence)).digest("hex")}`,
  );
  expect(inventory.contractReportEvidence.packages).toHaveLength(2);
  expect(inventory.contractReportEvidence.packages[1]?.baseline).toMatchObject({
    name: "@opendesignai/shell-sdk",
    version: "0.1.0-alpha.1",
    registry: "https://registry.npmjs.org/",
  });
  expect(buildGatewayInventory(workspace.path, shell).contractReport).toBe(
    inventory.contractReport,
  );
});
