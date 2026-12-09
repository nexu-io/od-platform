import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { json } from "./contract-index.ts";
import { assertPackedBoundary } from "./package-boundary.ts";
import { pack } from "./packed-fixture.ts";
import { packedImports, sharedApiConfig, sharedPackFiles } from "./shared-api-config.ts";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");
const write = (path: string, value: unknown) => writeFileSync(path, json(value));

it("builds and consumes a neutral additive entry outside the workspace", () => {
  using temporary = tempDirectory("od-neutral-entry-");
  const [current] = sharedApiConfig(root);
  const config = {
    ...current!,
    entries: [
      ...current!.entries,
      { subpath: "./runtime", stem: "runtime", sources: "src", bootstrap: true as const },
    ],
    schemas: [...current!.schemas, { path: "schema/runtime.v1.json", bootstrap: true as const }],
  };
  const directory = join(temporary.path, "packages/contracts");
  const tarballs = join(temporary.path, "tarballs");
  const consumer = join(temporary.path, "consumer");
  for (const path of [join(directory, "src"), join(directory, "schema"), tarballs, consumer])
    mkdirSync(path, { recursive: true });
  const name = "@opendesignai/contracts";
  const exports = Object.fromEntries([
    ...config.entries.map(({ subpath, stem }) => [
      subpath,
      { types: `./dist/${stem}.d.ts`, default: `./dist/${stem}.js` },
    ]),
    ...config.schemas.map(({ path }) => [`./${path}`, `./${path}`]),
    ["./package.json", "./package.json"],
  ]);
  write(join(directory, "package.json"), {
    name,
    version: "1.0.0",
    type: "module",
    license: "Apache-2.0",
    files: ["dist", "schema"],
    exports,
  });
  for (const { stem } of config.entries)
    writeFileSync(
      join(directory, `src/${stem}.ts`),
      `export const fixture = "${stem}" as const;\n`,
    );
  for (const { path } of config.schemas) write(join(directory, path), { type: "object" });
  const compilerOptions = {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    lib: ["ES2022"],
    types: [],
    strict: true,
    resolveJsonModule: true,
  };
  write(join(directory, "tsconfig.json"), { compilerOptions, include: ["src"] });
  const build = {
    entry: Object.fromEntries(config.entries.map(({ stem }) => [stem, `src/${stem}.ts`])),
    platform: "neutral",
    format: "esm",
    dts: { generator: "oxc" },
    exports: false,
    failOnWarn: true,
  };
  writeFileSync(join(directory, "tsdown.config.mjs"), `export default ${json(build)};`);
  execFileSync(
    join(root, "packages/contracts/node_modules/.bin/tsdown"),
    ["--config", "tsdown.config.mjs"],
    { cwd: directory, stdio: "pipe" },
  );
  const validated = sharedApiConfig(temporary.path, [config]);
  const tarball = pack({ name, dir: directory, files: sharedPackFiles(config) }, tarballs);
  assertPackedBoundary(join(tarballs, tarball));
  write(join(consumer, "package.json"), {
    name: "fixture-consumer",
    private: true,
    type: "module",
    dependencies: { [name]: `file:../tarballs/${tarball}` },
  });
  execFileSync(
    "bash",
    ["-e", "-c", "npm install --offline --ignore-scripts --no-audit --no-fund"],
    { cwd: consumer, stdio: "pipe" },
  );
  const imports = packedImports(validated);
  const runtime = 'import { fixture } from "@opendesignai/contracts/runtime";\n';
  writeFileSync(
    join(consumer, "verify.mjs"),
    imports + runtime + 'if (fixture !== "runtime") throw new Error("Wrong packed entry");\n',
  );
  expect(execFileSync(process.execPath, ["verify.mjs"], { cwd: consumer, encoding: "utf8" })).toBe(
    "",
  );
  writeFileSync(
    join(consumer, "verify.ts"),
    imports + runtime + 'const actual: "runtime" = fixture; void actual;\n',
  );
  for (const [module, moduleResolution] of [
    ["NodeNext", "NodeNext"],
    ["ESNext", "Bundler"],
  ]) {
    write(join(consumer, "tsconfig.json"), {
      compilerOptions: { ...compilerOptions, module, moduleResolution, noEmit: true },
      files: ["verify.ts"],
    });
    execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", "tsconfig.json"], {
      cwd: consumer,
      stdio: "pipe",
    });
  }
}, 30_000);
