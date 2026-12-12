import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { fileSha256 } from "./gateway-inventory.ts";
import { tempDirectory } from "./temp-directory.ts";
import { publishedEntryExists } from "./published-api.ts";

let registryServer: Server | undefined;
afterEach(async () => {
  if (registryServer) {
    registryServer.closeAllConnections();
    await registryServer[Symbol.asyncDispose]();
    registryServer = undefined;
  }
});

const script = resolve(import.meta.dirname, "../check-api.ts");
const declaration =
  "export interface Input { required: string; }\nexport declare function call(input: Input): string;\n";
const movedType = "type Media = { src: string }; export interface Placement { media: Media[]; }";
const packages = [
  ["contracts", "testing"],
  ["shell-sdk", "react"],
] as const;

type BaselineDefect =
  | "missing-declarations"
  | "empty-declarations"
  | "missing-schema"
  | "bad-schema"
  | "non-object-schema"
  | "missing-export"
  | "changed-export"
  | "new-entry-without-declarations"
  | "new-schema-without-file"
  | "published-new-entry"
  | "relocated-type";

async function fixture(root: string, defect?: BaselineDefect) {
  const baseline = join(root, "baseline");
  mkdirSync(baseline);
  cpSync(resolve(import.meta.dirname, "../../.oxfmtrc.json"), join(root, ".oxfmtrc.json"));
  for (const [name, entry] of packages) {
    const directory = join(root, "packages", name);
    mkdirSync(join(directory, "dist"), { recursive: true });
    mkdirSync(join(directory, "src", entry), { recursive: true });
    const exports = Object.fromEntries(
      [".", `./${entry}`].map((key) => [
        key,
        {
          types: `./dist/${key === "." ? "index" : entry}.d.ts`,
          default: `./dist/${key === "." ? "index" : entry}.js`,
        },
      ]),
    );
    Object.assign(exports, { "./package.json": "./package.json" });
    if (name === "contracts") {
      Object.assign(exports, {
        "./schema/product-manifest.v1.json": "./schema/product-manifest.v1.json",
        "./schema/feature-tree.v1.json": "./schema/feature-tree.v1.json",
      });
      mkdirSync(join(directory, "schema"));
      cpSync(
        resolve(import.meta.dirname, "../../packages/contracts/schema/feature-tree.v1.json"),
        join(directory, "schema/feature-tree.v1.json"),
      );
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
    writeFileSync(join(directory, `dist/${entry}.d.ts`), declaration);
    const stage = join(baseline, name);
    const packedRoot = join(stage, "package");
    cpSync(directory, packedRoot, { recursive: true });
    if (defect === "relocated-type") {
      if (name === "contracts") {
        writeFileSync(join(directory, "dist/index.d.ts"), declaration + movedType);
      } else {
        writeFileSync(join(packedRoot, "dist/index.d.ts"), declaration + movedType);
        writeFileSync(
          join(directory, "dist/index.d.ts"),
          declaration + 'export { Placement } from "@opendesignai/contracts";',
        );
      }
    }
    if (name === "contracts") {
      const declarations = join(packedRoot, "dist/testing.d.ts");
      const schema = join(packedRoot, "schema/product-manifest.v1.json");
      if (defect === "missing-declarations") rmSync(declarations);
      if (defect === "empty-declarations") writeFileSync(declarations, "");
      if (defect === "missing-schema") rmSync(schema);
      if (defect === "bad-schema") writeFileSync(schema, '{"type":42}');
      if (defect === "non-object-schema") writeFileSync(schema, "42");
      if (
        defect === "new-entry-without-declarations" ||
        defect === "new-schema-without-file" ||
        defect === "published-new-entry"
      ) {
        const additional = {
          ...(defect !== "new-schema-without-file" && {
            "./runtime": { types: "./dist/runtime.d.ts", default: "./dist/runtime.js" },
          }),
          ...(defect !== "new-entry-without-declarations" && {
            "./schema/runtime.v1.json": "./schema/runtime.v1.json",
          }),
        };
        if (defect === "published-new-entry") {
          writeFileSync(join(packedRoot, "dist/runtime.d.ts"), declaration);
          writeFileSync(
            join(packedRoot, "schema/runtime.v1.json"),
            '{"type":"object","properties":{"name":{"type":"string"}}}',
          );
        }
        writeFileSync(
          join(packedRoot, "package.json"),
          JSON.stringify({
            name: "@opendesignai/contracts",
            version: "0.1.0-alpha.1",
            exports: { ...exports, ...additional },
          }),
        );
      }
      if (defect === "changed-export") {
        writeFileSync(
          join(packedRoot, "package.json"),
          JSON.stringify({
            name: "@opendesignai/contracts",
            version: "0.1.0-alpha.1",
            exports: {
              ...exports,
              "./testing": { types: "./dist/testing.d.ts", default: "./dist/old-testing.js" },
            },
          }),
        );
      }
      if (defect === "missing-export") {
        const { ["./testing"]: _removed, ...remaining } = exports;
        writeFileSync(
          join(packedRoot, "package.json"),
          JSON.stringify({
            name: "@opendesignai/contracts",
            version: "0.1.0-alpha.1",
            exports: remaining,
          }),
        );
      }
    }
    const packed = join(baseline, `${name}.tgz`);
    execFileSync("tar", ["-czf", packed, "-C", stage, "package"]);
    const version = "0.1.0-alpha.1";
    const integrity = `sha512-${createHash("sha512").update(readFileSync(packed)).digest("base64")}`;
    writeFileSync(
      join(baseline, `${name}.json`),
      JSON.stringify({
        name: `@opendesignai/${name}`,
        "dist-tags": { alpha: version },
        versions: {
          [version]: {
            version,
            dist: { tarball: `https://registry.npmjs.org/${name}.tgz`, integrity },
          },
          "0.1.0-alpha.0": { version: "0.1.0-alpha.0" },
        },
        time: { "0.1.0-alpha.0": "2026-01-01", [version]: "2026-01-02" },
      }),
    );
  }
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const name = /^(?:\/@opendesignai\/(contracts|shell-sdk)|\/(contracts|shell-sdk)\.tgz)$/.exec(
      path,
    );
    const filename = name?.[1] ? `${name[1]}.json` : name?.[2] ? `${name[2]}.tgz` : "";
    const file = join(baseline, filename);
    if (!filename || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": filename.endsWith(".json") ? "application/json" : "application/octet-stream",
    });
    response.end(readFileSync(file));
  });
  registryServer = server;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No registry fixture address");
  const origin = `http://127.0.0.1:${address.port}`;
  const preload = join(root, "registry.mjs");
  writeFileSync(
    preload,
    `
import https from "node:https";
import { get } from "node:http";
import { syncBuiltinESMExports } from "node:module";
https.get = (url, options, callback) => get(new URL(url.pathname, ${JSON.stringify(origin)}), options, callback);
syncBuiltinESMExports();
`,
  );
  const run = (entry: string, ...args: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done, reject) => {
      execFile(
        process.execPath,
        ["--import", preload, entry, ...args],
        {
          cwd: root,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error && typeof error.code !== "number") {
            reject(error);
          } else {
            done({ status: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
          }
        },
      );
    });
  return {
    check: (...args: string[]) => run(script, ...args),
    run,
    record: join(baseline, "contracts.json"),
  };
}

it("requires explicit permission to bootstrap a genuinely new published subpath", () => {
  const before = {
    name: "@opendesignai/contracts",
    version: "0.1.0-alpha.1",
    exports: { ".": { types: "./dist/index.d.ts" }, "./testing": { types: "./dist/testing.d.ts" } },
  };
  const entry = "./runtime";
  const after = {
    ...before,
    exports: { ...before.exports, [entry]: { types: "./dist/runtime.d.ts" } },
  };
  expect(publishedEntryExists(before, after, entry, true)).toBe(false);
  expect(publishedEntryExists(before, after, "./testing", true)).toBe(true);
  expect(() => publishedEntryExists(before, after, entry)).toThrow("Missing published export");
  expect(() => publishedEntryExists(before, before, entry, true)).toThrow(
    "Missing candidate export",
  );
  expect(() => publishedEntryExists({ ...before, exports: {} }, after, entry, true)).toThrow(
    "Invalid published package manifest",
  );
  expect(() =>
    publishedEntryExists(
      { ...before, exports: { ...before.exports, "./*": "./dist/*.js" } },
      after,
      entry,
      true,
    ),
  ).toThrow("pattern or folder exports");
  expect(() =>
    publishedEntryExists(
      { ...before, exports: { ...before.exports, [entry]: null } },
      after,
      entry,
      true,
    ),
  ).toThrow("Invalid published export");
  expect(() =>
    publishedEntryExists({ ...before, name: "@example/other" }, after, entry, true),
  ).toThrow("Invalid published package manifest");
  expect(() =>
    publishedEntryExists(
      { ...before, exports: { ...before.exports, ".": null } },
      after,
      entry,
      true,
    ),
  ).toThrow("Invalid published package manifest");
  expect(() =>
    publishedEntryExists(
      { ...before, exports: { ...before.exports, import: "./dist/index.js" } },
      after,
      entry,
      true,
    ),
  ).toThrow("Invalid published package manifest");
  expect(() =>
    publishedEntryExists(
      { ...before, exports: { ...before.exports, "./runtime/": "./dist/" } },
      after,
      entry,
      true,
    ),
  ).toThrow("pattern or folder exports");
  expect(() =>
    publishedEntryExists(
      before,
      { ...after, exports: { ...after.exports, [entry]: null } },
      entry,
      true,
    ),
  ).toThrow("Missing candidate export");
});

it.each([
  ["missing-declarations", "dist/testing.d.ts"],
  ["empty-declarations", "Missing published declarations"],
  ["missing-schema", "schema/product-manifest.v1.json"],
  ["bad-schema", "Invalid published schema"],
  ["non-object-schema", "Invalid published schema"],
  ["missing-export", "Missing published export"],
] as const)(
  "fails closed on an integrity-verified old package with %s",
  async (defect, diagnostic) => {
    using workspace = tempDirectory("published-api-");
    const { check } = await fixture(workspace.path, defect);
    const result = await check("--update");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(diagnostic);
    expect(result.stderr).toContain("Not writing the API snapshots");
  },
);

it.each([
  [
    "removed export",
    "shell-sdk",
    "index",
    "export declare function call(input: Input): string;",
    "",
    "call",
  ],
  [
    "changed required property",
    "contracts",
    "index",
    "required: string;",
    "required: number;",
    "required",
  ],
  [
    "added required property",
    "contracts",
    "testing",
    "required: string;",
    "required: string;\n  added: number;",
    "added",
  ],
  ["changed return type", "shell-sdk", "react", "): string;", "): number;", "call"],
])(
  "rejects a %s in %s/%s even after updating the snapshots",
  async (_, pkg, subpath, before, after, changed) => {
    using workspace = tempDirectory("published-api-");
    const { check } = await fixture(workspace.path);
    const initial = await check("--update");
    expect(initial.status).toBe(0);
    const dir = join(workspace.path, "packages", pkg);
    const current = join(dir, `dist/${subpath}.d.ts`);
    const snapshot = join(dir, `api/${pkg}${subpath === "index" ? "" : `-${subpath}`}.api.d.ts`);
    writeFileSync(current, declaration.replace(before, after));
    writeFileSync(snapshot, readFileSync(snapshot, "utf8").replace(before, after).trimEnd() + "\n");
    const result = await check();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("API matches the snapshots (5 files).");
    expect(result.stderr).toContain(
      `API published baseline check failed against @opendesignai/${pkg}@0.1.0-alpha.1`,
    );
    expect(result.stderr).toContain(changed);
    const update = await check("--update");
    expect(update.status).toBe(1);
    expect(update.stderr).toContain("Not writing the API snapshots");
  },
);

it("checks publication and a valid PR base independently", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: workspace.path,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet");
  const dir = join(workspace.path, "packages/shell-sdk");
  const current = join(dir, "dist/index.d.ts");
  const snapshot = join(dir, "api/shell-sdk.api.d.ts");
  const commit = () => {
    git("add", "packages");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "Fixture",
    );
    return git("rev-parse", "HEAD");
  };
  writeFileSync(
    current,
    declaration.replace("required: string;", "required: string; optional?: number;"),
  );
  expect((await check("--update")).status).toBe(0);
  const base = commit();
  commit();
  writeFileSync(current, declaration);
  writeFileSync(snapshot, readFileSync(snapshot, "utf8").replace("  optional?: number;\n", ""));
  const unpublishedRegression = await check("--base", base);
  expect(unpublishedRegression.status).toBe(1);
  expect(unpublishedRegression.stderr).toContain("API base check: the build breaks the API");
  expect(unpublishedRegression.stdout).toContain(
    "API published baseline check: no breaking changes against @opendesignai/shell-sdk@0.1.0-alpha.1.",
  );
  expect(unpublishedRegression.stdout).toContain("API matches the snapshots (5 files).");

  writeFileSync(current, declaration.replace("required: string;", "required: number;"));
  writeFileSync(
    snapshot,
    readFileSync(snapshot, "utf8").replace("required: string;", "required: number;"),
  );
  const changedBase = commit();
  commit();
  const publishedRegression = await check("--base", changedBase);
  expect(publishedRegression.status).toBe(1);
  expect(publishedRegression.stdout).toContain("API base check: no breaking changes against base");
  expect(publishedRegression.stdout).toContain("API matches the snapshots (5 files).");
  expect(publishedRegression.stderr).toContain(
    "API published baseline check failed against @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

const moduleUrl = (name: string) =>
  JSON.stringify(pathToFileURL(resolve(import.meta.dirname, name)).href);

async function bootstrapFixture(root: string, defect?: BaselineDefect) {
  const { run } = await fixture(root, defect);
  const contracts = join(root, "packages/contracts");
  const path = join(contracts, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8")) as { exports: Record<string, unknown> };
  pkg.exports["./runtime"] = { types: "./dist/runtime.d.ts", default: "./dist/runtime.js" };
  pkg.exports["./schema/runtime.v1.json"] = "./schema/runtime.v1.json";
  writeFileSync(path, JSON.stringify(pkg));
  writeFileSync(
    join(contracts, "dist/runtime.d.ts"),
    defect === "published-new-entry"
      ? declaration.replace("): string;", "): number;")
      : declaration,
  );
  writeFileSync(join(contracts, "schema/runtime.v1.json"), '{"type":"object"}');
  const driver = join(root, "bootstrap.mjs");
  writeFileSync(
    driver,
    `
import { checkPublishedApi } from ${moduleUrl("published-api.ts")};
import { sharedApiConfig } from ${moduleUrl("shared-api-config.ts")};
const config = sharedApiConfig(${JSON.stringify(resolve(import.meta.dirname, "../.."))}).map((pkg) =>
  pkg.directory === "contracts" ? { ...pkg, entries: [...pkg.entries, {
    subpath: "./runtime", stem: "runtime", sources: "src", bootstrap: true,
  }], schemas: [...pkg.schemas, { path: "schema/runtime.v1.json", bootstrap: true }] } : pkg);
console.log(JSON.stringify(await checkPublishedApi(${JSON.stringify(root)}, config)));
`,
  );
  return run(driver);
}

it("reports addition for a genuinely absent new entry and schema", async () => {
  using workspace = tempDirectory("published-api-");
  const result = await bootstrapFixture(workspace.path);
  expect(result.status).toBe(0);
  const report = JSON.parse(result.stdout) as Awaited<
    ReturnType<typeof import("./published-api.ts").checkPublishedApi>
  >;
  expect(report.packages[0]?.candidate.entries.at(-1)).toMatchObject({
    comparison: "addition",
    entry: "@opendesignai/contracts/runtime",
  });
  expect(report.packages[0]?.candidate.schemas.at(-1)).toMatchObject({
    comparison: "addition",
    schema: "schema/runtime.v1.json",
  });
  expect(report.packages[0]?.breaking).toEqual([]);
});

it.each([
  ["new-entry-without-declarations", "dist/runtime.d.ts"],
  ["new-schema-without-file", "schema/runtime.v1.json"],
] as const)("fails closed for a previously exported but missing %s", async (defect, diagnostic) => {
  using workspace = tempDirectory("published-api-");
  const result = await bootstrapFixture(workspace.path, defect);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(diagnostic);
});

it("compares a previously published entry even when addition is configured", async () => {
  using workspace = tempDirectory("published-api-");
  const result = await bootstrapFixture(workspace.path, "published-new-entry");
  expect(result.status).toBe(0);
  const report = JSON.parse(result.stdout) as Awaited<
    ReturnType<typeof import("./published-api.ts").checkPublishedApi>
  >;
  expect(report.packages[0]?.breaking).toEqual(
    expect.arrayContaining([
      expect.stringContaining("@opendesignai/contracts/runtime"),
      expect.stringContaining("schema/runtime.v1.json"),
    ]),
  );
  expect(report.packages[0]?.candidate.entries.at(-1)).not.toHaveProperty("comparison");
  expect(report.packages[0]?.candidate.schemas.at(-1)).not.toHaveProperty("comparison");
});

it("rejects empty built declarations before updating snapshots", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path);
  writeFileSync(join(workspace.path, "packages/contracts/dist/testing.d.ts"), "");
  const result = await check("--update");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Missing built declarations");
});

it("allows an optional property and refuses a missing npm publication record", async () => {
  using workspace = tempDirectory("published-api-");
  const { check, record } = await fixture(workspace.path);
  writeFileSync(
    join(workspace.path, "packages/shell-sdk/dist/index.d.ts"),
    declaration.replace("required: string;", "required: string; optional?: number;"),
  );
  const allowed = await check("--update");
  expect(allowed.status).toBe(0);
  writeFileSync(record, '{"versions":{},"time":{}}');
  const missing = await check();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("No published version record for @opendesignai/contracts");
});

it("fails closed when a published SDK record has no retrievable tarball", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path);
  expect((await check("--update")).status).toBe(0);
  rmSync(join(workspace.path, "baseline/shell-sdk.tgz"));
  const missing = await check();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain(
    "Cannot retrieve published tarball for @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

it("rejects a tarball that does not match the registry's integrity record", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path);
  writeFileSync(join(workspace.path, "baseline/shell-sdk.tgz"), "corrupt");
  const result = await check("--update");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Published tarball integrity mismatch for @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

it("checks published package exports and manifest schema constraints", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path);
  const initial = await check("--update");
  expect(initial.status).toBe(0);
  const contracts = join(workspace.path, "packages/contracts");
  const schema = join(contracts, "schema/product-manifest.v1.json");
  const optional = {
    type: "object",
    required: ["name"],
    properties: { name: { type: "string" }, title: { type: "string" } },
  };
  writeFileSync(schema, JSON.stringify(optional));
  expect((await check()).status).toBe(0);
  writeFileSync(schema, JSON.stringify({ ...optional, required: ["name", "title"] }));
  const breaking = await check();
  expect(breaking.status).toBe(1);
  expect(breaking.stderr).toContain("Changed schema at schema/product-manifest.v1.json.required");
  writeFileSync(schema, JSON.stringify(optional));
  const path = join(contracts, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8")) as { exports: Record<string, unknown> };
  delete pkg.exports["./testing"];
  writeFileSync(path, JSON.stringify(pkg));
  const removed = await check();
  expect(removed.status).toBe(1);
  expect(removed.stderr).toContain("shared API exports → ./testing");
});

it("compares the actual published export even with a valid current configuration", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path, "changed-export");
  const result = await check("--update");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("changed or removed package export ./testing");
});

it("proves type relocation against verified published declarations across checked entries", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path, "relocated-type");
  const result = await check("--update");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "no breaking changes against @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
  const target = join(workspace.path, "packages/contracts/dist/index.d.ts");
  writeFileSync(target, declaration + movedType.replace("src: string", "src: number"));
  const changed = await check("--update");
  expect(changed.status).toBe(1);
  expect(changed.stderr).toContain("@opendesignai/shell-sdk: (local) Media: removed");
  writeFileSync(target, declaration);
  const missing = await check("--update");
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("@opendesignai/shell-sdk: (local) Media: removed");
});

it("uses an alpha-only registry record even when the candidate has a newer version", async () => {
  using workspace = tempDirectory("published-api-");
  const { check } = await fixture(workspace.path);
  for (const [name] of packages) {
    const path = join(workspace.path, "packages", name, "package.json");
    writeFileSync(path, readFileSync(path, "utf8").replace("0.1.0-alpha.1", "0.1.0-alpha.2"));
  }
  const result = await check("--update");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "no breaking changes against @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

it("emits SDK snapshot identity, real source and reproducible report evidence in the gateway inventory", async () => {
  using workspace = tempDirectory("published-api-");
  const { check, run } = await fixture(workspace.path);
  const initial = await check("--update");
  expect(initial.status).toBe(0);
  const shell = join(workspace.path, "shell");
  mkdirSync(join(shell, "assets"), { recursive: true });
  writeFileSync(join(shell, "index.html"), "<html></html>");
  writeFileSync(join(shell, "assets/index-AbCdEfGh.js"), "export {};");
  const driver = join(workspace.path, "inventory.mjs");
  writeFileSync(
    driver,
    `
import { buildGatewayInventory } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "../build-gateway-inventory.ts")).href)};
console.log(JSON.stringify(await buildGatewayInventory(${JSON.stringify(workspace.path)}, ${JSON.stringify(shell)})));
`,
  );
  const result = await run(driver);
  expect(result.status).toBe(0);
  const inventory = JSON.parse(result.stdout) as Awaited<
    ReturnType<typeof import("../build-gateway-inventory.ts").buildGatewayInventory>
  >;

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
  const repeated = await run(driver);
  expect(repeated.status).toBe(0);
  expect(repeated.stdout).toBe(result.stdout);
  const current = join(workspace.path, "packages/shell-sdk/dist/index.d.ts");
  writeFileSync(current, declaration.replace("): string;", "): number;"));
  const incompatible = await run(driver);
  expect(incompatible.status).toBe(1);
  expect(incompatible.stderr).toContain("Published API compatibility failed");
  writeFileSync(current, declaration);
  const missingSnapshot = join(workspace.path, "packages/contracts/api/contracts-testing.api.d.ts");
  const contents = readFileSync(missingSnapshot, "utf8");
  rmSync(missingSnapshot);
  const incomplete = await run(driver);
  expect(incomplete.status).toBe(1);
  expect(incomplete.stderr).toContain("Missing contracts API snapshots");
  writeFileSync(missingSnapshot, contents);
  rmSync(join(workspace.path, "baseline/shell-sdk.tgz"));
  const unavailable = await run(driver);
  expect(unavailable.status).toBe(1);
  expect(unavailable.stderr).toContain(
    "Cannot retrieve published tarball for @opendesignai/shell-sdk@0.1.0-alpha.1",
  );
});

it("rejects a stray snapshot in the configured shared package inventory", async () => {
  using workspace = tempDirectory("published-api-");
  const { check, run } = await fixture(workspace.path);
  expect((await check("--update")).status).toBe(0);
  const extraSnapshot = join(workspace.path, "packages/contracts/api/contracts-extra.api.d.ts");
  writeFileSync(extraSnapshot, declaration);
  const driver = join(workspace.path, "inventory.mjs");
  writeFileSync(
    driver,
    `import { sharedPackageInventory } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "shared-package-inventory.ts")).href)};\nawait sharedPackageInventory(${JSON.stringify(workspace.path)});\n`,
  );
  const stray = await run(driver);
  expect(stray.status).toBe(1);
  expect(stray.stderr).toContain("contracts API snapshots");
  expect(stray.stderr).toContain("contracts-extra.api.d.ts");
});
