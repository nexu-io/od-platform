import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import gameExample from "../packages/contracts/smoke/external-product/game.open-design.json" with { type: "json" };
import { productBasePath } from "../packages/contracts/src/product-binding.ts";
import { tempDirectory } from "./lib/temp-directory.ts";
import { pack, type PackageToPack } from "./lib/packed-fixture.ts";
import { pnpm } from "./lib/pnpm.ts";

const root = resolve(import.meta.dirname, "..");
using work = tempDirectory("od-app-scaffold-");
const tarballs = join(work.path, "tarballs");
const tools = join(work.path, "tools");
mkdirSync(tarballs);
mkdirSync(tools);
const packPlatform = (name: string, files: PackageToPack["files"]) => {
  const pkg = `@opendesignai/${name}`;
  return [
    pkg,
    "file:" +
      join(tarballs, pack({ name: pkg, dir: join(root, "packages", name), files }, tarballs)),
  ] as const;
};
const platformPackages = Object.fromEntries([
  packPlatform("contracts", ["dist/index.js", "dist/testing.js"]),
  packPlatform("shell-sdk", ["dist/index.js"]),
  packPlatform("dev-runtime", ["dist/od-app.js", "dist/shell/index.html"]),
  packPlatform("create-app", ["dist/create-app.js"]),
]);
function writeJson(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}
function install(dir: string) {
  writeFileSync(
    join(dir, "pnpm-workspace.yaml"),
    "overrides:\n" +
      Object.entries(platformPackages)
        .map(([name, file]) => `  "${name}": "${file}"\n`)
        .join(""),
  );
  pnpm(["install", "--prefer-offline", "--ignore-scripts", "--no-frozen-lockfile"], dir);
}
writeJson(join(tools, "package.json"), {
  private: true,
  dependencies: { "@opendesignai/create-app": platformPackages["@opendesignai/create-app"] },
});
install(tools);
const creator = join(tools, "node_modules/@opendesignai/create-app/dist/create-app.js");
execFileSync(process.execPath, [creator, "alpha"], { cwd: work.path, stdio: "inherit" });
assert.notEqual(spawnSync(process.execPath, [creator, "alpha"], { cwd: work.path }).status, 0);
assert.notEqual(spawnSync(process.execPath, [creator, "settings"], { cwd: work.path }).status, 0);
const project = join(work.path, "alpha");
const generatedPackage = JSON.parse(readFileSync(join(project, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};
for (const pkg of ["contracts", "shell-sdk", "dev-runtime"]) {
  const { version } = JSON.parse(
    readFileSync(join(root, "packages", pkg, "package.json"), "utf8"),
  ) as { version: string };
  const name = "@opendesignai/" + pkg;
  assert.equal(
    { ...generatedPackage.dependencies, ...generatedPackage.devDependencies }[name],
    version,
    "scaffold pins the current platform packages",
  );
}
install(project);
execFileSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict";
import { createServer } from "vite";
const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const status = await (await fetch(origin + "/__od/dev/status")).json();
  assert.equal(status.negotiation.outcome, "load");
  const page = await fetch(origin + "/alpha/example", { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("/@vite/client"));
  assert.equal((await fetch(origin + "/src/app.js")).status, 200);
} finally {
  await server.close();
}
`,
  ],
  { cwd: project, stdio: "inherit", timeout: 30_000 },
);
pnpm(["run", "build"], project);
const manifest = join(project, "open-design.json");
const cli = join(project, "node_modules/@opendesignai/dev-runtime/dist/od-app.js");
function run(...args: string[]) {
  return JSON.parse(
    execFileSync(process.execPath, [cli, ...args], { cwd: project, encoding: "utf8" }),
  );
}
function fails(pattern: RegExp, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: project, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, pattern);
}
const check = ["check", "--manifest", manifest, "--tier", "L2"];
const evidence = run(...check);
assert.equal(evidence.ok, true);
assert.match(evidence.evidence.contractIndexSha256, /^[0-9a-f]{64}$/);
assert.equal(evidence.tck[0].route, "/alpha");
assert.equal(evidence.css, "pass");
assert.match(evidence.artifact.files["app.js"], /^[0-9a-f]{64}$/);
assert.equal(evidence.negotiation.negotiation.load, true);
fails(/budget/, ...check, "--budget", "1");
const builtEntry = join(project, "dist/app.js");
const builtOriginal = readFileSync(builtEntry, "utf8");
writeFileSync(builtEntry, builtOriginal + '\nimport "some-library/global.css";\n');
fails(/artifact imports must be bundled/, ...check);
writeFileSync(builtEntry, builtOriginal);
const testSource = join(project, "src/app.test.ts");
writeFileSync(testSource, 'import { checkProduct } from "@opendesignai/contracts/testing";\n');
assert.equal(run(...check).ok, true);
unlinkSync(testSource);
const manifestOriginal = readFileSync(manifest, "utf8");
const pkgPath = join(project, "package.json");
const pkgOriginal = readFileSync(pkgPath, "utf8");
const pkgWithExports = JSON.parse(pkgOriginal);
delete pkgWithExports.exports["./open-design.json"];
writeJson(pkgPath, pkgWithExports);
fails(/must export the checked/, ...check);
const preloadManifest = JSON.parse(manifestOriginal);
preloadManifest.od.app.preload = ["./Preload"];
writeJson(manifest, preloadManifest);
writeJson(pkgPath, {
  ...JSON.parse(pkgOriginal),
  exports: { ...JSON.parse(pkgOriginal).exports, "./Preload": "./src/app.js" },
});
fails(/within dist/, ...check);
writeFileSync(manifest, manifestOriginal);
writeFileSync(pkgPath, pkgOriginal);
const css = join(project, "dist/style.css");
writeFileSync(css, ".unscoped{color:red}");
fails(/CSS must be anchored/, ...check);
writeFileSync(css, '[data-od-product="alpha"] h1{color:red}');
assert.equal(run(...check).ok, true);
writeFileSync(css, '[data-od-product="alpha"] + .shell{color:red}');
fails(/CSS must be anchored/, ...check);
writeFileSync(css, '[data-od-product="alpha"] h1{color:red}');
const source = join(project, "src/app.js");
const original = readFileSync(source, "utf8");
writeFileSync(source, original + '\nimport "@opendesignai/shell/src/registry";\n');
fails(/layer boundary/, ...check);
writeFileSync(source, original);

const packed = pack(
  { name: "alpha", dir: project, files: ["dist/app.js", "open-design.json"] },
  tarballs,
);
const pinBytes = readFileSync(join(tarballs, packed));
writeFileSync(join(tarballs, "alpha.tgz"), pinBytes);
const registration = {
  name: "alpha",
  appId: "alpha-cloud",
  repo: "fixture/alpha",
  owner: ["fixture"],
  aliases: {
    sourceProduct: "alpha",
    clientSource: "alpha-cloud",
    hostFamily: "alpha-cloud",
    od_origin: "alpha-cloud",
  },
  tier: "L2",
  pin: {
    repo: "fixture/alpha",
    commit: "a".repeat(40),
    package: "alpha",
    version: "0.1.0",
    integrity: "sha512-" + createHash("sha512").update(pinBytes).digest("base64"),
  },
  delivery: "bundled",
  env: { local: { serviceUrl: "http://host.docker.internal:4174" } },
  session: {},
  legacyRoutes: ["/old-alpha"],
  smoke: { routes: ["/alpha", "/alpha/example"], firstLoadBudget: { gzip: 102400 } },
  kase: {},
};
const product = join(project, "product.json");
const platform = join(work.path, "platform");
for (const dir of ["registry", "compose", "deploy"])
  mkdirSync(join(platform, dir), { recursive: true });
for (const file of [
  "packages/contracts/package.json",
  "packages/shell-sdk/package.json",
  "registry/products.json",
  "registry/contract-index.json",
  "registry/redirects.json",
  "registry/migration.json",
  "compose/registry.motion.json",
  "deploy/registry.local.json",
  "compose/apps.generated.json",
])
  cpSync(join(root, file), join(platform, file));
const generatedFile = join(platform, "compose/apps.generated.json");
const before = readFileSync(generatedFile, "utf8");
const register = ["register", "--manifest", manifest, "--platform", platform, "--check"];
const base = productBasePath("game");
const gameManifest = JSON.parse(manifestOriginal);
gameManifest.name = "game";
gameManifest.od.tracking = gameExample.od.tracking;
writeJson(manifest, gameManifest);
const game = {
  ...registration,
  name: "game",
  appId: "game-cloud",
  aliases: {
    sourceProduct: gameExample.od.tracking.product,
    clientSource: "game-cloud",
    hostFamily: "game-cloud",
    od_origin: "game-cloud",
  },
  legacyRoutes: [],
  smoke: { ...registration.smoke, routes: [base, base + "/example"] },
};
writeFileSync(css, '[data-od-product="game"] h1{color:red}');
writeJson(product, game);
assert.deepEqual(
  run(...check).tck.map(({ route }: { route: string }) => route),
  game.smoke.routes,
);
assert.equal(run(...register).after.apps.game.appId, game.appId);
writeJson(product, { ...game, smoke: { ...game.smoke, routes: [base, base + "maker"] } });
fails(/inside the product base path/, ...check);
fails(/inside the product base path/, ...register);
writeFileSync(manifest, manifestOriginal);
writeFileSync(css, '[data-od-product="alpha"] h1{color:red}');
writeJson(product, { ...registration, pin: { ...registration.pin, integrity: undefined } });
fails(/integrity/, ...register);
writeJson(product, { ...registration, appId: "openmotion" });
fails(/appId conflict/, ...register);
writeJson(product, { ...registration, appId: "settings" });
fails(/appId conflict/, ...register);
writeJson(product, { ...registration, aliases: { ...registration.aliases, od_origin: "api" } });
fails(/identity conflict/, ...register);
for (const name of ["@opendesignai/contracts", "@opendesignai/motion", "@opendesignai/shell"]) {
  writeJson(product, { ...registration, pin: { ...registration.pin, package: name } });
  fails(/package conflict/, ...register);
}
for (const suffix of ["?", "#"]) {
  writeJson(product, {
    ...registration,
    env: { local: { serviceUrl: registration.env.local.serviceUrl + suffix } },
  });
  fails(/without credentials, query or fragment/, ...register);
}
writeJson(product, { ...registration, legacyRoutes: ["/settings/account"] });
fails(/path conflict/, ...register);
writeJson(product, registration);
writeFileSync(css, '@property --other-progress{syntax:"*";inherits:false}');
fails(/@property --other-progress/, ...register);
writeFileSync(css, ':where([data-od-product="alpha"]) h1{color:red}');
writeJson(product, {
  ...registration,
  smoke: { ...registration.smoke, firstLoadBudget: { gzip: 150000 } },
});
assert.equal(run(...check).artifact.budget, 150000);
assert.equal(run(...register).artifact.budget, 150000);
fails(/budget/, ...register, "--budget", "1");
writeJson(product, registration);
const platformContracts = join(platform, "packages/contracts/package.json");
writeJson(platformContracts, { version: "999.0.0" });
fails(/shared package range mismatch/, ...register);
cpSync(join(root, "packages/contracts/package.json"), platformContracts);
const draft = run(...register);
assert.deepEqual(draft.artifact, run(...check).artifact);
assert.equal(draft.schema, "pass");
assert.equal(draft.conflicts, "pass");
assert.equal(draft.after.registries.local.products[0].name, "alpha");
assert.equal(draft.after.apps.alpha.appId, "alpha-cloud");
assert.equal(readFileSync(generatedFile, "utf8"), before, "registration is read-only");
writeJson(product, { ...registration, pin: { ...registration.pin, package: "wrong-package" } });
fails(/pin.package must match/, ...check);
writeJson(product, registration);
writeFileSync(
  builtEntry,
  `
const initialPath = location.pathname;
export function mount(element) {
  if (initialPath !== location.pathname) throw new Error("stale module realm");
  element.textContent = initialPath;
  return {unmount() { element.replaceChildren(); }};
}
`,
);
assert.equal(run(...check).ok, true);
writeFileSync(builtEntry, builtOriginal);
assert.equal(run(...check).tck.length, 2);
mkdirSync(join(platform, "products/alpha"), { recursive: true });
cpSync(product, join(platform, "products/alpha/product.json"));
fails(/generation drift/, "generate", "--platform", platform, "--check");
writeJson(generatedFile, draft.after);
assert.deepEqual(run("generate", "--platform", platform, "--check").generated, draft.after);
const symlink = join(platform, "products/beta");
symlinkSync(project, symlink);
fails(/symlinks are not allowed/, "generate", "--platform", platform, "--check");
unlinkSync(symlink);
fails(/name conflict/, ...register);
run("generate", "--platform", root, "--check");

const out = join(work.path, "shell");
const registryOut = join(work.path, "registry.json");
execFileSync(
  process.execPath,
  [
    join(root, "scripts/compose-apps.ts"),
    "--app-root",
    platform,
    "--tarballs",
    tarballs,
    "--out-dir",
    out,
    "--registry-out",
    registryOut,
  ],
  { cwd: root, stdio: "inherit" },
);
const startup = JSON.parse(readFileSync(join(out, ".od-startup.json"), "utf8"));
assert.ok(startup.alpha);
assert.deepEqual(JSON.parse(readFileSync(registryOut, "utf8")).products, [
  { name: "alpha", serviceUrl: registration.env.local.serviceUrl },
]);
writeFileSync(join(tarballs, "alpha.tgz"), Buffer.concat([pinBytes, Buffer.from("tampered")]));
const tampered = spawnSync(
  process.execPath,
  [
    join(root, "scripts/compose-apps.ts"),
    "--app-root",
    platform,
    "--tarballs",
    tarballs,
    "--out-dir",
    out,
    "--registry-out",
    registryOut,
  ],
  { cwd: root, encoding: "utf8" },
);
assert.notEqual(tampered.status, 0);
assert.match(tampered.stderr, /pin integrity mismatch/);
writeFileSync(join(tarballs, "alpha.tgz"), pinBytes);
console.log(
  "Packed scaffold, L2 TCK, conflict/drift negatives and data-only local composition passed.",
);

if (process.argv.includes("--docker")) {
  const context = join(work.path, "image-context");
  mkdirSync(context);
  const tracked = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8" },
  );
  for (const file of new Set(tracked.split("\0").filter(Boolean))) {
    mkdirSync(join(context, file, ".."), { recursive: true });
    cpSync(join(root, file), join(context, file));
  }
  for (const file of ["compose/apps.generated.json", "products/alpha/product.json"]) {
    mkdirSync(join(context, file, ".."), { recursive: true });
    cpSync(join(platform, file), join(context, file));
  }
  mkdirSync(join(context, ".compose/app-pins"), { recursive: true });
  cpSync(join(tarballs, "alpha.tgz"), join(context, ".compose/app-pins/alpha.tgz"));
  const compose = [
    "compose",
    "-p",
    "od-app-scaffold-" + process.pid,
    "-f",
    join(context, "deploy/compose.apps.yaml"),
  ];
  const docker = (...args: string[]) =>
    execFileSync("docker", [...compose, ...args], { encoding: "utf8" });
  try {
    execFileSync("docker", [...compose, "build"], { stdio: "inherit" });
    docker("create");
    docker("cp", "gateway:/app/registry/products.json", join(work.path, "image-registry.json"));
    docker("cp", "gateway:/app/shell/.od-startup.json", join(work.path, "image-startup.json"));
    assert.deepEqual(
      JSON.parse(readFileSync(join(work.path, "image-registry.json"), "utf8")).products,
      [{ name: "alpha", serviceUrl: registration.env.local.serviceUrl }],
    );
    assert.ok(JSON.parse(readFileSync(join(work.path, "image-startup.json"), "utf8")).alpha);
    execFileSync(
      "docker",
      [
        ...compose,
        "run",
        "--rm",
        "--no-deps",
        "-T",
        "gateway",
        "node",
        "--input-type=module",
        "-e",
        `
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
const gateway = spawn(process.execPath, ["dist/main.mjs"], { stdio: ["ignore", "pipe", "inherit"] });
try {
  await Promise.race([
    once(gateway.stdout, "data", { signal: AbortSignal.timeout(10000) }),
    once(gateway, "exit").then(() => { throw new Error("gateway exited before startup"); })
  ]);
  const origin = "http://127.0.0.1:8787";
  const registry = await (await fetch(origin + "/__od/registry")).json();
  assert.deepEqual(registry.products, [{ name: "alpha" }]);
  const page = await fetch(origin + "/alpha/example", { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<!doctype html>/i);
} finally {
  gateway.kill("SIGTERM");
}
`,
      ],
      { stdio: "inherit", timeout: 30_000 },
    );
    console.log("Local Compose built a gateway image with the registered and composed alpha app.");
  } finally {
    docker("down", "--rmi", "local");
  }
}
