import { fork } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import workspace from "../../package.json" with { type: "json" };
import { pack, readCatalog, type PackageToPack } from "./packed-fixture.ts";
import { pnpm } from "./pnpm.ts";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");
const fixture = join(root, "fixtures/product-alpha");
const contracts = "@opendesignai/contracts";
const runtime = "@opendesignai/dev-runtime";
const packages: PackageToPack[] = [
  { name: contracts, dir: join(root, "packages/contracts"), files: ["dist/index.js"] },
  {
    name: "@opendesignai/shell-sdk",
    dir: join(root, "packages/shell-sdk"),
    files: ["dist/react.js"],
  },
  {
    name: runtime,
    dir: join(root, "packages/dev-runtime"),
    files: ["dist/index.js", "dist/vite.js", "dist/shell/index.html", "dist/shell-meta.json"],
  },
];

export async function startPackedDevRuntime() {
  const work = tempDirectory("od-dev-runtime-smoke-");
  const dir = join(realpathSync(work.path), "product");
  try {
    prepare(dir);
    const server = fork(join(dir, "server.mjs"), [], { cwd: dir });
    const exit = once(server, "close");
    const close = async () => {
      server.kill();
      await exit;
    };
    try {
      const origin: unknown = await Promise.race([
        once(server, "message", { signal: AbortSignal.timeout(20_000) }).then(([url]) => url),
        exit.then(([code]) => {
          throw new Error(`Vite exited before listening (code ${code})`);
        }),
      ]);
      if (typeof origin !== "string") throw new Error("Vite did not report an HTTP origin");
      return {
        origin,
        dir,
        async [Symbol.asyncDispose]() {
          try {
            await close();
          } finally {
            work.remove();
          }
        },
      };
    } catch (error) {
      await close();
      throw error;
    }
  } catch (error) {
    work.remove();
    throw error;
  }
}

function prepare(dir: string) {
  const tarballs = join(dir, "../tarballs");
  mkdirSync(tarballs);
  mkdirSync(dir);
  const files: Record<string, string> = {};
  for (const pkg of packages) files[pkg.name] = `file:../tarballs/${pack(pkg, tarballs)}`;

  cpSync(join(fixture, "src"), join(dir, "src"), { recursive: true });
  cpSync(join(fixture, "open-design.json"), join(dir, "open-design.json"));
  cpSync(join(fixture, "vite.dev-runtime.config.ts"), join(dir, "vite.config.ts"));
  const dependencies = [
    "@tailwindcss/vite",
    "@vitejs/plugin-react",
    "react",
    "react-dom",
    "react-router",
    "tailwindcss",
    "vite",
  ];
  const catalog = readCatalog(dependencies);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "acme-product",
      private: true,
      license: "Apache-2.0",
      type: "module",
      packageManager: workspace.packageManager,
      dependencies: {
        ...files,
        ...Object.fromEntries(dependencies.map((name) => [name, catalog[name]])),
      },
    }),
  );
  writeFileSync(
    join(dir, "pnpm-workspace.yaml"),
    `overrides:\n  "${contracts}": "${files[contracts]}"\n`,
  );
  writeFileSync(
    join(dir, "server.mjs"),
    `
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await server.listen();
process.send("http://127.0.0.1:" + server.httpServer.address().port);
process.once("SIGTERM", async () => {
  await server.close();
  process.disconnect();
});
`,
  );
  pnpm(["install", "--prefer-offline", "--no-frozen-lockfile"], dir);

  for (const name of Object.keys(files)) {
    const installed = realpathSync(join(dir, "node_modules", name));
    const fromFixture = relative(dir, installed);
    if (isAbsolute(fromFixture) || fromFixture === ".." || fromFixture.startsWith(`..${sep}`)) {
      throw new Error(`${name} resolved outside its external installation`);
    }
  }
}
