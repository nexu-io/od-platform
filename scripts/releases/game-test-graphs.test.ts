import { MOTION_PRODUCT, TEST_MOTION_PARTITION } from "../../registry/motion-delivery.ts";
import session from "../../registry/game-session.json" with { type: "json" };
import gameMount from "../../registry/game-mount.json" with { type: "json" };
import { designSites } from "../../registry/design-delivery.ts";
import builds from "../../registry/test-app-builds.json" with { type: "json" };
import { randomUUID } from "node:crypto";
import { ogsdOrigin, ogsdBase } from "../../registry/ogsd-game.ts";
import { mountedReader } from "../../apps/gateway/src/game-mount.ts";
import { laneOptions, laneShell } from "../lib/ogsd-fixture.ts";
import { checkHostReadback } from "./host-readback.ts";
import { overlay } from "../../registry/game-test-overlay.ts";
import motionRegistry from "../../compose/registry.motion.json" with { type: "json" };
import { laneGame } from "../../apps/gateway/src/ogsd.ts";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { digest } from "../../apps/gateway/src/motion-metadata.ts";
import { execFile, spawnSync } from "node:child_process";
import {
  cpSync,
  unlinkSync,
  mkdirSync,
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { productBasePath } from "../../packages/contracts/src/product-binding.ts";
import { createGateway } from "../../apps/gateway/src/app.ts";
import { parseRegistry } from "../../apps/gateway/src/registry.ts";
import { initialPointer, readState } from "../../apps/gateway/src/pointers/model.ts";
import { FilePointerStore } from "../../apps/gateway/src/pointers/file.ts";
import {
  artifact as writeArtifact,
  body,
  documentHost,
  fileCurrentReader,
  host,
  writeJson,
} from "../lib/motion-release-fixture.ts";
import { checkArchiveReceipt } from "./test-archive.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { buildGameFixtures, gameFixtures } from "./game-test-graphs.ts";

const source = "a".repeat(40);
const signer = "build-game-test";
const fixtures = resolve("scripts/fixtures/attestation");
const publisher =
  "arn:aws:sts::186593931982:assumed-role/refly-test-od-game-artifact-publisher/fixture";

function install(root: string, label: string, environment = "test", overrides = {}) {
  return spawnSync(
    process.execPath,
    [
      "scripts/releases/motion-release.ts",
      "install",
      "--app",
      "game",
      "--environment",
      environment,
      "--store",
      join(root, "store"),
      "--artifact",
      join(root, "build", label),
    ],
    {
      encoding: "utf8",
      env: {
        PATH: `${fixtures}:${dirname(process.execPath)}:/usr/bin:/bin`,
        FIXTURE_SIGNER: signer,
        ...overrides,
      },
    },
  );
}

it("installs exactly the two rebuilt Test Game graphs with the main platform signer", async () => {
  using temp = tempDirectory("game-test-install-");
  const root = join(temp.path, "build");
  await buildGameFixtures(root);
  await expect(buildGameFixtures(root)).rejects.toThrow("EEXIST");
  for (const { label, graph } of gameFixtures) {
    const result = install(temp.path, label);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(graph);
  }
});

it("fails closed on missing or unrelated attestations and wrong deployment scopes", async () => {
  using temp = tempDirectory("game-test-reject-");
  await buildGameFixtures(join(temp.path, "build"));
  for (const overrides of [
    { FIXTURE_ATTESTATION: "unsigned" },
    { FIXTURE_SIGNER: "publish-staging-release" },
  ]) {
    const result = install(temp.path, "N", "test", overrides);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("provenance verification failed");
  }
  for (const env of ["local", "staging", "prod"])
    expect(install(temp.path, "N", env).status).toBe(1);
  expect(existsSync(join(temp.path, "store", "releases", gameFixtures[1].graph))).toBe(false);
});

function archiveEnvironment(root: string, overrides: object) {
  return {
    PATH: `${root}:${fixtures}:${dirname(process.execPath)}:/usr/bin:/bin`,
    FIXTURE_SIGNER: signer,
    FIXTURE_SOURCE: source,
    FIXTURE_ROLE: publisher,
    AWS_ACCESS_KEY_ID: "fixture",
    AWS_SECRET_ACCESS_KEY: "fixture",
    AWS_SESSION_TOKEN: "fixture",
    ...overrides,
  };
}

function fakeArchive(root: string) {
  writeFileSync(
    join(root, "aws"),
    `#!${process.execPath}
const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
const { hash } = require("node:crypto");
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
assert.equal(option("--region"), "us-east-1");
assert.equal(option("--cli-connect-timeout"), "5");
assert.equal(option("--cli-read-timeout"), "30");
if (args.includes("get-caller-identity")) {
  console.log(process.env.FIXTURE_ROLE);
  process.exit(0);
}
const op = option("s3api");
const key = option("--key");
assert.equal(option("--expected-bucket-owner"), "186593931982");
assert.equal(option("--bucket"), "refly-test-od-gateway-assets-186593931982");
const target = path.join(__dirname, key);
fs.appendFileSync(path.join(__dirname, "calls"), op + " " + key + "\\n");
if (op === "get-object") {
  fs.copyFileSync(target, args.at(-1));
} else {
  assert.equal(op, "put-object");
  assert.equal(option("--if-none-match"), "*");
  const bytes = fs.readFileSync(option("--body"));
  assert.equal(option("--checksum-sha256"), hash("sha256", bytes, "base64"));
  if (process.env.FIXTURE_DENY || fs.existsSync(target)) {
    console.error(process.env.FIXTURE_DENY ? "(AccessDenied) PutObject" : "(PreconditionFailed) PutObject");
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes, { flag: "wx" });
}
`,
    { mode: 0o755 },
  );
  return (
    overrides = {},
    args = ["scripts/releases/game-test-archive.ts", join(root, "build"), source],
  ) =>
    spawnSync(process.execPath, args, {
      encoding: "utf8",
      env: archiveEnvironment(root, overrides),
    });
}

it("checks both descriptors, files, builder SHA and role before the first write", async () => {
  using temp = tempDirectory("game-test-preflight-");
  const build = join(temp.path, "build");
  await buildGameFixtures(build);
  const archive = fakeArchive(temp.path);
  for (const overrides of [
    { FIXTURE_SIGNER: "ci" },
    { FIXTURE_ATTESTATION: "unsigned" },
    { FIXTURE_SOURCE: "b".repeat(40) },
  ])
    expect(archive(overrides).stderr).toContain("provenance verification failed");
  expect(archive({ FIXTURE_ROLE: publisher.replace("test", "staging") }).stderr).toContain(
    "dedicated Test publisher",
  );
  for (const path of ["files/App.js", "release.json"]) {
    const file = join(build, "N", path);
    const original = readFileSync(file);
    appendFileSync(file, " ");
    expect(install(temp.path, "N").status).toBe(1);
    expect(archive().stderr).toContain("Unexpected Test Game fixture: N");
    writeFileSync(file, original);
  }
  expect(existsSync(join(temp.path, "calls"))).toBe(false);
}, 15_000);

it("reads back every create or collision and never overwrites mismatched bytes", async () => {
  using temp = tempDirectory("game-test-archive-");
  await buildGameFixtures(join(temp.path, "build"));
  const archive = fakeArchive(temp.path);
  const expected = gameFixtures.flatMap(({ graph }) =>
    ["files/App.js", "release.json"].flatMap((file) =>
      ["put-object", "get-object"].map((op) => `${op} app-releases/test/game/${graph}/${file}\n`),
    ),
  );
  for (const attempt of [1, 2]) {
    const result = archive();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(readFileSync(join(temp.path, "calls"), "utf8")).toBe(expected.join("").repeat(attempt));
  }
  expect(archive({ FIXTURE_DENY: "1" }).stderr).toContain("archive write failed");
  const existing = join(temp.path, "app-releases/test/game", gameFixtures[0].graph, "files/App.js");
  writeFileSync(existing, "changed");
  expect(archive().stderr).toContain("archive digest mismatch");
  expect(readFileSync(existing, "utf8")).toBe("changed");
}, 15_000);

async function testApp(root: string) {
  const store = join(root, "game");
  const build = join(root, "dist");
  const shellDir = join(root, "shell");
  const registryFile = join(root, "registry.json");
  await documentHost(shellDir);
  await writeJson(registryFile, {
    products: [
      { name: "motion", serviceUrl: "http://motion.example" },
      { name: "game", serviceUrl: "http://game.example" },
    ],
    appDelivery: ["game"],
  });
  mkdirSync(join(build, ".vite"), { recursive: true });
  mkdirSync(join(build, "assets"));
  await writeJson(join(build, ".vite/manifest.json"), {
    app: { file: "App.js", isEntry: true, css: ["assets/game.css"] },
  });
  await writeJson(join(build, ".vite/game.json"), {
    manifest: { ...body.manifest, name: "game" },
    shared: body.shared,
  });
  writeFileSync(join(build, "App.js"), 'export const mount = () => import("./assets/lazy.js");');
  writeFileSync(join(build, "assets/game.css"), "[data-od-product=game] .game { color: red }");
  const exec = fakeArchive(root);
  const cli = (args: string[]) => [
    "scripts/releases/motion-release.ts",
    ...args,
    "--app",
    "game",
    "--store",
    store,
    "--registry",
    registryFile,
    "--host",
    shellDir,
  ];
  const run = (args: string[], overrides = {}) =>
    exec({ FIXTURE_SIGNER: "build-test-app", ...overrides }, cli(args));
  const ok = (args: string[]) => {
    const result = run(args);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return result.stdout.trim();
  };
  const scope = ["--environment", "test"];
  const prepare = (label: string) => {
    const sha = label.repeat(40);
    const dir = join(root, label);
    writeFileSync(join(build, "assets/lazy.js"), label);
    const version = ok(["pack", "--build", build, "--artifact", dir, "--source", sha]);
    const installArgs = ["install", ...scope, "--artifact", dir];
    expect(run(installArgs, { FIXTURE_SIGNER: signer }).status).toBe(1);
    expect(run(installArgs, { FIXTURE_REF: "refs/heads/feat/design-gateway" }).status).toBe(1);
    expect(ok(installArgs)).toBe(version);
    const release = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"));
    const args = ["archive", "--to", version, "--builder", source, "--source", sha];
    return { version, sha, release, args };
  };
  return { build, store, shellDir, registryFile, run, ok, scope, prepare, cli };
}

it("publishes signed multi-file graphs, switches two Test gateways and keeps old assets", async () => {
  using temp = tempDirectory("test-app-delivery-");
  const root = temp.path;
  const { store, shellDir, registryFile, run, ok, scope, prepare, cli } = await testApp(root);
  const previous = prepare("b");
  for (const overrides of [
    { FIXTURE_ROLE: publisher.replace("game", "other") },
    { FIXTURE_SOURCE: previous.sha },
    { FIXTURE_ATTESTATION: "unsigned" },
  ])
    expect(run([...previous.args, ...scope], overrides).status).toBe(1);
  expect(run([...previous.args, "--environment", "prod"]).status).toBe(1);
  expect(run([...previous.args.slice(0, -1), source, ...scope]).stderr).toContain("product source");
  expect(existsSync(join(root, "calls"))).toBe(false);
  expect(run([...previous.args, ...scope], { FIXTURE_DENY: "1" }).status).toBe(1);
  expect(existsSync(join(root, "app-releases/test/game", previous.version, "release.json"))).toBe(
    false,
  );
  const publish = async ({ args, release, version }: ReturnType<typeof prepare>) => {
    await expect(checkArchiveReceipt(store, release)).rejects.toThrow("ENOENT");
    expect(ok([...args, ...scope])).toBe(version);
    await checkArchiveReceipt(store, release);
    expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n").slice(-2)).toEqual(
      ["put-object", "get-object"].map(
        (op) => op + " app-releases/test/game/" + version + "/release.json",
      ),
    );
    return version;
  };
  const a = await publish(previous);
  const b = await publish(prepare("c"));
  const activate = (generation: string, from: string, to: string) => [
    "activate",
    ...scope,
    "--expect-generation",
    generation,
    "--expect",
    from,
    "--to",
    to,
    "--fallback",
    a,
    "--actor",
    "operator",
    "--approval",
    "test",
    "--reason",
    "switch",
  ];
  const initial = activate("0", "b4", b);
  const table = ["--table", "refly-test-od-release-pointers", "--region", "us-east-1"];
  for (const action of ["check-hosts", "status"]) {
    expect(
      run([action, ...scope, ...table, "--game-test-partition", "game-mount-trial"]).stderr,
    ).toContain("Game pointer does not match");
  }
  expect(run([...initial, ...table]).stderr).toContain("dedicated Test publisher");
  expect(run([...initial, ...table.slice(0, -1), "us-west-2"]).stderr).toContain(
    "fixed Test pointer",
  );
  await checkDynamoReceipts(
    root,
    cli([...initial, ...table]),
    previous,
    () => ok([...previous.args, ...scope]),
    cli(["status", ...scope, ...table]),
    "game",
  );
  ok(initial);
  expect(run(initial).status).toBe(1);
  const pointer = new FilePointerStore(store, { environment: "test", app: "game" });
  const gateways = [1, 2].map(() =>
    createGateway({
      deployment: "test",
      shellDir,
      registry: parseRegistry(readFileSync(registryFile, "utf8")),
      appPointers: new Map([["game", fileCurrentReader(pointer)]]),
      appArchive: async (_request, path) => {
        const file = join(root, path);
        if (!existsSync(file)) return new Response(null, { status: 404 });
        const bytes = readFileSync(file);
        return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
      },
    }),
  );
  const verify = async (version: string) => {
    for (const gateway of gateways) {
      const page = await gateway.request(productBasePath("game") + "/", {
        headers: { Accept: "text/html" },
      });
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain(`"@od/game":"/__od/releases/game/${version}/App.js"`);
      expect(html).toContain(`/__od/releases/game/${version}/assets/game.css`);
    }
  };
  await verify(b);
  ok(activate("1", b, a));
  await vi.waitFor(() => verify(a), { timeout: 5000 });
  for (const gateway of gateways) {
    expect(await (await gateway.request("/__od/registry")).json()).toEqual({
      products: [{ name: "motion" }, { name: "game" }],
    });
    expect((await gateway.request("/__od/game-fixture/v1/app.mjs")).status).toBe(404);
    for (const [version, expected] of [
      [a, "b"],
      [b, "c"],
    ]) {
      const base = "/__od/releases/game/" + version + "/";
      expect(await (await gateway.request(base + "assets/lazy.js")).text()).toBe(expected);
      expect((await gateway.request(base + "release.json")).status).toBe(404);
    }
  }
}, 30_000);

it.each([laneGame, overlay])(
  "verifies $partition before activation",
  verifyIsolatedRelease,
  30_000,
);

async function verifyIsolatedRelease(site: typeof laneGame) {
  using temp = tempDirectory("ogsd-test-release-");
  const root = temp.path;
  const { registryFile, run, scope, prepare, cli, ok } = await testApp(root);
  const registry = {
    products: [
      { name: "motion", serviceUrl: site.motion, features: { diskless: true } },
      { name: "game", serviceUrl: site.service },
    ],
    services: motionRegistry.services,
    sharedSessionCookies: { motion: "omm_session" },
    home: "/motion/explore",
    defaultLocale: "zh-CN",
    links: { mcpSetup: "/motion/mcp-setup" },
    appDelivery: ["game"],
    gameTestPartition: site.partition,
  };
  const graph = prepare("c");
  const second = join(root, "second");
  const lane = [...scope, "--game-test-partition", site.partition, "--host", second];
  const table = ["--table", "refly-test-od-release-pointers", "--region", "us-east-1"];
  const status = ["status", ...lane, ...table];
  for (const changes of [
    { sharedSessionCookies: { motion: "om_session" } },
    { motionDelivery: "import-map" },
    { gameTestPartition: "game-mount-1214" },
    { products: [{ name: "motion", serviceUrl: "https://other.invalid" }, registry.products[1]] },
    { products: [registry.products[0], { name: "game", serviceUrl: "https://other.invalid" }] },
  ]) {
    await writeJson(registryFile, { ...registry, ...changes });
    expect(run(status).stderr).toMatch(/OGSD|gameTestPartition/);
  }
  await writeJson(registryFile, registry);
  expect(run([...graph.args, ...scope]).stderr).toContain("OGSD");
  expect(
    run(["status", ...scope, ...table, "--game-test-partition", "game-mount-1214"]).stderr,
  ).toContain("OGSD");
  expect(run([...status.slice(0, -1), "us-west-2"]).stderr).toContain(
    "Invalid fixed Test Game pointer",
  );
  await host(second, "19.2.8");
  expect(run([...graph.args, ...lane]).stderr).toContain("host fingerprint");
  expect(existsSync(join(root, "calls"))).toBe(false);
  await documentHost(second);
  const descriptor = join(second, ".od-motion-host.json");
  const bytes = readFileSync(descriptor);
  appendFileSync(descriptor, "\n");
  expect(run([...graph.args, ...lane]).stderr).toContain("descriptor SHA");
  writeFileSync(descriptor, bytes);
  const archive = () => ok([...graph.args, ...lane]);
  expect(archive()).toBe(graph.version);
  const activate = cli([
    "activate",
    ...lane,
    ...table,
    "--expect-generation",
    "0",
    "--expect",
    "b4",
    "--to",
    graph.version,
    "--fallback",
    graph.version,
    "--actor",
    "operator",
    "--approval",
    "test",
    "--reason",
    "switch",
  ]);
  await checkDynamoReceipts(root, activate, graph, archive, cli(status), site.partition);
  if (site !== overlay) return;
  await writeJson(registryFile, {
    ...registry,
    motionDelivery: "import-map",
    motionTestPartition: "motion-mount-shared-test",
  });
  expect(archive()).toBe(graph.version);
}

function replaceOption(args: string[], flag: string, value?: string) {
  const index = args.indexOf(flag);
  if (index < 0) throw new Error("Missing option " + flag);
  return args.toSpliced(index, 2, ...(value === undefined ? [] : [flag, value]));
}

async function rejectMotionTargets(
  run: (args: string[], overrides?: object) => Promise<unknown>,
  args: string[],
) {
  await expect(run(args, { FIXTURE_SIGNER: "ci" })).rejects.toMatchObject({
    stderr: expect.stringContaining("provenance verification failed"),
  });
  for (const invalid of [
    replaceOption(args, "--to", "b4"),
    replaceOption(args, "--fallback", "b4"),
    replaceOption(args, "--fallback"),
  ])
    await expect(run(invalid)).rejects.toMatchObject({
      stderr: expect.stringContaining("Test Motion requires an immutable fallback"),
    });
}

async function pointerFixture(root: string, product = "game", role?: string) {
  let conflict = false;
  const operations: string[] = [];
  const transactions: string[] = [];
  let current: unknown;
  const audit: unknown[] = [];
  const server = createServer((req, res) => {
    const operation = String(req.headers["x-amz-target"]).split(".").at(-1)!;
    operations.push(operation);
    let payload = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      payload += chunk;
    });
    req.on("end", () => {
      if (operation === "TransactWriteItems") {
        if (conflict) {
          res.writeHead(400, { "Content-Type": "application/x-amz-json-1.0" });
          res.end(
            JSON.stringify({
              __type: "TransactionCanceledException",
              CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
            }),
          );
          return;
        }
        transactions.push(payload);
        const [record, entry] = JSON.parse(payload).TransactItems;
        current = record.Put.Item;
        audit.push(entry.Put.Item);
      }
      res.writeHead(200, { "Content-Type": "application/x-amz-json-1.0" });
      res.end(
        JSON.stringify(
          operation === "GetItem"
            ? { Item: current }
            : operation === "Query"
              ? { Items: audit }
              : {},
        ),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local DynamoDB endpoint");
  const env = archiveEnvironment(root, {
    FIXTURE_SIGNER: "build-test-app",
    FIXTURE_ROLE:
      role ??
      publisher.replace(
        "game-artifact",
        product === MOTION_PRODUCT ? "motion-pointer" : "release-pointers",
      ),
    AWS_ENDPOINT_URL_DYNAMODB: "http://127.0.0.1:" + address.port,
  });
  const run = (command: string[], overrides = {}) =>
    promisify(execFile)(process.execPath, command, {
      env: { ...env, ...overrides },
      timeout: 5000,
    });
  return {
    run,
    operations,
    transactions,
    conflict() {
      conflict = true;
    },
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

async function checkDynamoReceipts(
  root: string,
  args: string[],
  previous: { version: string },
  recover: () => string,
  status: string[],
  expectedApp: string,
  next?: string,
) {
  const product = expectedApp === TEST_MOTION_PARTITION ? MOTION_PRODUCT : "game";
  await using fixture = await pointerFixture(root, product);
  const { run, operations, transactions } = fixture;
  const activate = () => run(args);
  const { stdout } = await run(status);
  expect(JSON.parse(stdout)).toMatchObject({
    environment: "test",
    app: expectedApp,
    generation: 0,
  });
  expect(operations.splice(0)).toEqual(["GetItem"]);
  const receipt = join(root, product, "test-" + previous.version + ".sha256");
  unlinkSync(receipt);
  await expect(activate()).rejects.toMatchObject({ stderr: expect.stringContaining("ENOENT") });
  writeFileSync(receipt, "invalid");
  await expect(activate()).rejects.toMatchObject({
    stderr: expect.stringContaining("Invalid Test App archive receipt"),
  });
  expect(operations).toEqual(["GetItem", "GetItem"]);
  expect(recover()).toBe(previous.version);
  if (next) await rejectMotionTargets(run, args);
  expect(transactions).toHaveLength(0);
  operations.length = 0;
  await activate();
  expect(operations).toEqual(["GetItem", "GetItem", "TransactWriteItems"]);
  expect(transactions).toHaveLength(1);
  const assertKeys = (transaction: string) => {
    const keys = JSON.parse(transaction).TransactItems.map(
      ({ Put }: { Put: { Item: { pk: { S: string } } } }) => Put.Item.pk.S,
    );
    expect(keys).toEqual(["test#" + expectedApp, "test#" + expectedApp]);
  };
  assertKeys(transactions[0]!);
  if (!next) return;
  let stable = previous.version;
  for (const [generation, version] of [previous.version, next, previous.version].entries()) {
    if (generation) {
      const update = replaceOption(args, "--expect-generation", String(generation));
      await run(replaceOption(replaceOption(update, "--expect", stable), "--to", version));
    }
    await run([status[0]!, "check-hosts", ...status.slice(2)]);
    const pointer = JSON.parse((await run(status)).stdout);
    expect(pointer).toMatchObject({
      app: expectedApp,
      generation: generation + 1,
      stable: version,
      emergencyFallback: previous.version,
    });
    expect(pointer.audit).toHaveLength(generation + 1);
    stable = version;
  }
  const unchanged = (await run(status)).stdout;
  const stale = { stderr: expect.stringContaining("Release pointer changed") };
  await expect(activate()).rejects.toMatchObject(stale);
  const update = replaceOption(args, "--expect-generation", "3");
  await expect(run(replaceOption(update, "--expect", next))).rejects.toMatchObject(stale);
  fixture.conflict();
  await expect(
    run(replaceOption(replaceOption(update, "--expect", stable), "--to", next)),
  ).rejects.toMatchObject(stale);
  expect((await run(status)).stdout).toBe(unchanged);
  expect(transactions).toHaveLength(3);
  for (const transaction of transactions.slice(1)) assertKeys(transaction);
}

it.each(["index.html", "assets/app.d.ts", "assets/export.xml", "file.unknownextension"])(
  "refuses %s before signing or archiving",
  async (file) => {
    using temp = tempDirectory("test-app-invalid-");
    const { build, store, run, scope, prepare } = await testApp(temp.path);
    const { release } = prepare("b");
    writeFileSync(join(build, file), "invalid");
    const artifact = join(temp.path, "invalid");
    expect(
      run(["pack", "--build", build, "--artifact", artifact, "--source", source]).stderr,
    ).toContain("Unsupported Test App asset");
    expect(existsSync(artifact)).toBe(false);
    const { version: _, ...bodyWithoutVersion } = release;
    bodyWithoutVersion.files = { ...release.files, [file]: digest("invalid") };
    const version = digest(JSON.stringify(bodyWithoutVersion));
    const dir = join(store, "releases", version);
    cpSync(join(store, "releases", release.version), dir, { recursive: true });
    writeFileSync(join(dir, "files", file), "invalid");
    await writeJson(join(dir, "release.json"), { ...bodyWithoutVersion, version });
    expect(
      run(["archive", ...scope, "--to", version, "--source", release.source, "--builder", source])
        .stderr,
    ).toContain("Unsupported Test App asset");
    expect(existsSync(join(temp.path, "calls"))).toBe(false);
  },
  15000,
);

it("checks serialized UTF-8 bytes before signing and refuses pinned rehearsal graphs in the App publisher", async () => {
  using temp = tempDirectory("test-app-scope-");
  const { build, run, scope } = await testApp(temp.path);
  await writeJson(join(build, ".vite/game.json"), {
    shared: body.shared,
    manifest: { ...body.manifest, name: "game", description: "é".repeat(4 * 1024 * 1024) },
  });
  expect(
    run(["pack", "--build", build, "--artifact", join(temp.path, "large"), "--source", source])
      .stderr,
  ).toContain("Oversized Test App metadata");
  const root = join(temp.path, "fixtures");
  await buildGameFixtures(root);
  const { label, graph } = gameFixtures[0];
  const dir = join(root, label);
  const overrides = { FIXTURE_SIGNER: signer };
  expect(run(["install", ...scope, "--artifact", dir], overrides).status).toBe(0);
  const product = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")).source;
  expect(
    run(["archive", ...scope, "--to", graph, "--source", product, "--builder", source], overrides)
      .stderr,
  ).toContain("Expected a registered Test App build");
  expect(existsSync(join(temp.path, "calls"))).toBe(false);
}, 15000);

async function motionCli(root: string) {
  const store = join(root, "motion");
  const shell = join(root, "shell");
  await documentHost(shell);
  const graph = await writeArtifact(join(root, "input"), body);
  const registryFile = join(root, "registry.json");
  const key = "motion-mount-shared-test";
  const registry = {
    products: [
      { name: "motion", serviceUrl: overlay.motion },
      { name: "game", serviceUrl: overlay.service },
    ],
    services: motionRegistry.services,
    sharedSessionCookies: { motion: "omm_session" },
    gameTestPartition: overlay.partition,
    appDelivery: ["game"],
    motionDelivery: "import-map",
    motionTestPartition: key,
  };
  await writeJson(registryFile, registry);
  const cli = "scripts/releases/motion-release.ts";
  const scope = [
    "--app",
    "motion",
    "--store",
    store,
    "--registry",
    registryFile,
    "--host",
    shell,
    "--environment",
    "test",
  ];
  const partition = ["--motion-test-partition", key];
  const archive = [
    cli,
    "archive",
    ...scope,
    "--to",
    graph.version,
    "--source",
    body.source,
    "--builder",
    source,
  ];
  const exec = fakeArchive(root);
  const role = {
    FIXTURE_ROLE: publisher.replace("game-artifact", "motion-artifact"),
    FIXTURE_SIGNER: "build-test-app",
  };
  const installMotion = (artifact = graph, revision = body.source, overrides = {}) =>
    exec({ ...role, ...overrides }, [
      cli,
      "install",
      ...scope,
      ...partition,
      "--artifact",
      artifact.artifactDir,
      "--builder",
      source,
      "--source",
      revision,
    ]);
  const publish = (overrides = {}) => exec({ ...role, ...overrides }, [...archive, ...partition]);
  const target = [
    ...scope,
    ...partition,
    "--table",
    "refly-test-od-release-pointers",
    "--region",
    "us-east-1",
  ];
  const activate = [
    cli,
    "activate",
    ...target,
    "--expect-generation",
    "0",
    "--expect",
    "b4",
    "--to",
    graph.version,
    "--fallback",
    graph.version,
    "--actor",
    "operator",
    "--approval",
    "approved",
    "--reason",
    "rehearsal",
  ];
  const status = [cli, "status", ...target];
  return {
    registryFile,
    registry,
    exec,
    role,
    archive,
    partition,
    installMotion,
    publish,
    status,
    activate,
    graph,
    store,
    key,
  };
}

it("rejects Test Motion archive and pointer scope mismatches", async () => {
  using temp = tempDirectory("test-motion-scope-");
  const root = temp.path;
  const {
    registryFile,
    registry,
    exec,
    role,
    archive,
    partition,
    publish,
    status,
    activate,
    installMotion,
    graph,
    store,
  } = await motionCli(root);
  for (const invalid of [
    { FIXTURE_SIGNER: "ci" },
    { FIXTURE_ATTESTATION: "unsigned" },
    { FIXTURE_REF: "refs/heads/feat/design-gateway" },
    { FIXTURE_SOURCE: "b".repeat(40) },
  ])
    expect(installMotion(graph, body.source, invalid).stderr).toContain("provenance");
  expect(installMotion(graph, "c".repeat(40)).stderr).toContain("product source");
  expect(existsSync(join(store, "releases", graph.version))).toBe(false);
  expect(installMotion().stdout.trim()).toBe(graph.version);
  expect(exec(role, archive).status).toBe(1);
  expect(publish({ FIXTURE_ROLE: publisher }).stderr).toContain("dedicated Test publisher");
  expect(publish({ FIXTURE_SIGNER: "ci" }).stderr).toContain("provenance");
  expect(publish({ FIXTURE_SOURCE: "b".repeat(40) }).stderr).toContain("provenance");
  await writeJson(registryFile, { ...registry, motionTestPartition: undefined });
  expect(publish().stderr).toContain("registry partition");
  expect(existsSync(join(root, "calls"))).toBe(false);
  await writeJson(registryFile, registry);
  const second = join(root, "second");
  await documentHost(second);
  appendFileSync(join(second, ".od-motion-host.json"), "\n");
  expect(exec(role, [...archive, ...partition, "--host", second]).stderr).toContain(
    "descriptor SHA",
  );
  const isolated = { ...role, AWS_ENDPOINT_URL_DYNAMODB: "http://127.0.0.1:1" };
  for (const invalid of [
    replaceOption(status, "--table", "refly-test-od-release-pointers-other"),
    replaceOption(status, "--region", "us-west-2"),
  ])
    expect(exec(isolated, invalid).stderr).toContain("Invalid Test Motion pointer");
  for (const invalid of [
    replaceOption(status, "--environment", "prod"),
    replaceOption(status, "--motion-test-partition", overlay.partition),
    replaceOption(
      replaceOption(status, "--motion-test-partition"),
      "--app",
      registry.motionTestPartition,
    ),
    [...status, "--game-test-partition", overlay.partition],
  ])
    expect(exec(isolated, invalid).stderr).toContain("Motion partition requires Test Motion");
  expect(exec(isolated, activate).stderr).toContain("dedicated Test publisher");
  const gameWriter = publisher.replace("game-artifact", "release-pointers");
  expect(exec({ ...isolated, FIXTURE_ROLE: gameWriter }, activate).stderr).toContain(
    "motion-pointer-publisher",
  );
}, 30000);

it("installs and archives two signed Test Motion builds, rolls back and rejects conflicts", async () => {
  using temp = tempDirectory("test-motion-publish-");
  const root = temp.path;
  const { exec, role, archive, partition, publish, status, activate, graph, installMotion, key } =
    await motionCli(root);
  expect(installMotion().stdout.trim()).toBe(graph.version);
  const recover = () => publish().stdout.trim();
  expect(recover()).toBe(graph.version);
  const prefix = join(root, "app-releases/test/motion", graph.version);
  expect(JSON.parse(readFileSync(join(prefix, "release.json"), "utf8"))).toMatchObject({
    version: graph.version,
  });
  expect(digest(readFileSync(join(prefix, "files/App.js")))).toBe(body.files["App.js"]);
  const revision = "b".repeat(40);
  const next = await writeArtifact(join(root, "input"), { ...body, source: revision });
  expect(installMotion(next, revision).stdout.trim()).toBe(next.version);
  const secondArchive = replaceOption(
    replaceOption(archive, "--source", revision),
    "--to",
    next.version,
  );
  expect(exec(role, [...secondArchive, ...partition]).stdout.trim()).toBe(next.version);
  await checkDynamoReceipts(root, activate, graph, recover, status, key, next.version);
}, 30000);

async function laneRotation(root: string) {
  const { cli, registryFile, scope, store } = await testApp(root);
  const { version, fingerprint: old } = await laneShell(root);
  await writeJson(registryFile, laneOptions.registry);
  await documentHost(join(root, "second"));
  const descriptor = readFileSync(join(store, "releases", version, "release.json"));
  writeFileSync(join(store, "test-" + version + ".sha256"), digest(descriptor));
  const fixture = await pointerFixture(root);
  const { transactions } = fixture;
  const lane = [
    ...scope,
    "--game-test-partition",
    laneGame.partition,
    "--host",
    join(root, "second"),
    "--table",
    "refly-test-od-release-pointers",
    "--region",
    "us-east-1",
  ];
  const args = cli([
    "activate",
    ...lane,
    "--expect-generation",
    "0",
    "--expect",
    "b4",
    "--to",
    version,
    "--fallback",
    version,
    "--actor",
    "operator",
    "--approval",
    "test",
    "--reason",
    "rotate",
  ]);
  const current = () =>
    JSON.parse(JSON.parse(transactions.at(-1)!).TransactItems[0].Put.Item.payload.S);
  const next = join(root, "next");
  const original = join(root, "original");
  await documentHost(original);
  await documentHost(next);
  await host(next, "19.2.10");
  const file = join(root, "pods.json");
  const receipt = join(root, "image.txt");
  const image = "sha256:" + digest("image");
  const evidence = ["--readback", file, "--image", image, "--image-receipt", receipt];
  const proof = async (fingerprint: string, generation: number, selected: string, other = {}) => {
    const hostSha = digest(readFileSync(join(root, "shell", ".od-motion-host.json")));
    writeFileSync(
      receipt,
      `OGSD gateway ${image}\n\nPlatform ${source}\n\nMotion ${source}\n\nHost SHA-256 ${hostSha}\n\nHost fingerprint ${fingerprint}\n`,
    );
    const pod = { ready: true, fingerprint, image, generation, version: selected };
    await writeJson(file, {
      partition: "test#" + laneGame.partition,
      observedAt: new Date().toISOString(),
      drained: true,
      pods: [
        { ...pod, uid: randomUUID() },
        { ...pod, uid: randomUUID(), ...other },
      ],
    });
  };
  return {
    ...fixture,
    args,
    lane,
    cli,
    version,
    old,
    current,
    next,
    original,
    evidence,
    proof,
    receipt,
    image,
    store,
  };
}

it("rotates OGSD hosts in both directions with two audited CAS writes each", async () => {
  using temp = tempDirectory("ogsd-rotate-");
  const root = temp.path;
  await using fixture = await laneRotation(root);
  const {
    run,
    transactions,
    args,
    lane,
    cli,
    version,
    old,
    current,
    next,
    original,
    evidence,
    proof,
  } = fixture;
  await run(args);
  const probe = async (shellDir: string) => {
    const reader = mountedReader("game", laneGame.partition, async () => current());
    const gateway = createGateway({
      ...laneOptions,
      shellDir,
      appStore: root,
      appPointers: new Map([["game", reader]]),
    });
    const page = await gateway.request(ogsdOrigin + ogsdBase, { headers: { accept: "text/html" } });
    return page.status;
  };
  const responses = () => Promise.all([probe(original), probe(next)]);
  expect(await responses()).toEqual([200, 503]);
  const fresh = JSON.parse(readFileSync(join(next, ".od-motion-host.json"), "utf8")).fingerprint;
  const update = replaceOption(
    replaceOption(args, "--expect", version),
    "--expect-generation",
    "1",
  );
  const rotate = replaceOption(replaceOption(update, "--to"), "--fallback");
  const begin = [...rotate.with(1, "prepare-hosts"), "--next-host", next];
  await run(begin);
  expect(await responses()).toEqual([200, 200]);
  expect(current()).toMatchObject({ hostFingerprint: [old, fresh], generation: 2 });
  await expect(run(begin)).rejects.toMatchObject({ stderr: expect.stringContaining("changed") });
  await expect(run(replaceOption(update, "--expect-generation", "2"))).rejects.toMatchObject({
    stderr: expect.stringContaining("host transition"),
  });
  const finish = [
    ...replaceOption(rotate.with(1, "finish-hosts"), "--expect-generation", "2"),
    ...evidence,
  ];
  const shells = async (v: string) => {
    for (const dir of ["shell", "second"]) await host(join(root, dir), v);
  };
  await shells("19.2.10");
  await proof(fresh, 2, version, { version: old });
  await expect(run(finish)).rejects.toMatchObject({ stderr: expect.stringContaining("readback") });
  await proof(fresh, 2, version);
  await run(finish);
  expect(await responses()).toEqual([503, 200]);
  expect(current()).toMatchObject({ hostFingerprint: [fresh], generation: 3 });
  await run(
    replaceOption(replaceOption(begin, "--expect-generation", "3"), "--next-host", original),
  );
  expect(await responses()).toEqual([200, 200]);
  expect(current()).toMatchObject({ hostFingerprint: [fresh, old], generation: 4 });
  await shells("19.2.9");
  await proof(old, 4, version);
  await run(replaceOption(finish, "--expect-generation", "4"));
  expect(current()).toMatchObject({ hostFingerprint: [old], generation: 5, stable: version });
  expect(await responses()).toEqual([200, 503]);
  expect(transactions).toHaveLength(5);
  expect(JSON.parse((await run(cli(["status", ...lane]))).stdout).audit).toHaveLength(5);
}, 30_000);

it("aborts OGSD preparation without changing a killed candidate rollout", async () => {
  using temp = tempDirectory("ogsd-abort-");
  await using fixture = await laneRotation(temp.path);
  const { args, store, current, run, version, next, old, proof, evidence, receipt, image } =
    fixture;
  const releases = join(store, "releases");
  const extra = async (label: string) => {
    const graph = await writeArtifact(releases, {
      ...body,
      source: label.repeat(40),
      manifest: { ...body.manifest, name: "game" },
    });
    writeFileSync(
      join(store, "test-" + graph.version + ".sha256"),
      digest(readFileSync(join(graph.artifactDir, "release.json"))),
    );
    return graph.version;
  };
  const selection = {
    ...readState(initialPointer({ environment: "test", app: laneGame.partition })),
    stable: version,
    candidate: await extra("b"),
    emergencyFallback: await extra("c"),
    kill: true,
    weight: 37,
    rolloutId: "rollout",
    rules: [{ kind: "internal" }, { kind: "country", countries: ["US"] }],
    approval: "test",
    hostFingerprint: [old],
  };
  const file = join(temp.path, "state.json");
  await writeJson(file, selection);
  const base = replaceOption(replaceOption(args, "--to"), "--fallback");
  const set = [...replaceOption(base.with(1, "set-pointer"), "--expect"), "--pointer", file];
  await run(set);
  const start = replaceOption(base, "--expect", selection.emergencyFallback);
  await run([
    ...replaceOption(start.with(1, "prepare-hosts"), "--expect-generation", "1"),
    "--next-host",
    next,
  ]);
  expect(current()).toMatchObject({
    ...selection,
    hostFingerprint: [old, expect.any(String)],
    generation: 2,
  });
  await expect(run(replaceOption(set, "--expect-generation", "2"))).rejects.toMatchObject({
    stderr: expect.stringContaining("host transition"),
  });
  const finish = [
    ...replaceOption(start.with(1, "finish-hosts"), "--expect-generation", "2"),
    ...evidence,
  ];
  await proof(old, 2, selection.emergencyFallback);
  const valid = readFileSync(receipt, "utf8");
  for (const bad of [
    valid.replace(image, "sha256:" + digest("wrong")),
    valid.replace(old, digest("mismatch")),
    valid.replace(/SHA-256 .+/, "SHA-256 " + digest("unrelated")),
  ]) {
    writeFileSync(receipt, bad);
    await expect(run(finish)).rejects.toMatchObject({ stderr: expect.stringContaining("receipt") });
  }
  writeFileSync(receipt, valid.replaceAll("\n\n", "\r\n  \t\r\n"));
  await run(finish);
  expect(current()).toMatchObject({ ...selection, generation: 3 });
}, 30_000);

const now = Date.parse("2026-12-17T00:05:00.000Z");
function readbackFixture(root: string) {
  const file = join(root, "readback.json");
  const partition = "test#" + laneGame.partition;
  const pod = {
    uid: "ba2428b3-05d4-4735-a807-1f7730c99508",
    ready: true,
    generation: 2,
    image: "sha256:" + digest("image"),
    fingerprint: digest("host"),
    version: digest("game"),
  };
  const evidence = {
    partition,
    observedAt: new Date(now - 900000).toISOString(),
    drained: true,
    pods: [pod, { ...pod, uid: randomUUID() }],
  };
  const check = () =>
    checkHostReadback(file, partition, 2, pod.image, pod.fingerprint, pod.version);
  return { file, evidence, check };
}

it.each([
  "2026-12-17T00:05:00Z",
  "2026-12-17T00:04:59.1Z",
  "2026-12-17T00:04:59.123456789012Z",
  "2026-12-17T00:05:00+00:00",
  "2026-12-17T00:05:00.123456+00:00",
  "2026-12-17T00:06:00.000Z",
])("accepts Game readback at %s", async (observedAt) => {
  using temp = tempDirectory("game-readback-");
  const { file, evidence, check } = readbackFixture(temp.path);
  using clock = vi.spyOn(Date, "now");
  clock.mockReturnValue(now);
  await writeJson(file, { ...evidence, observedAt });
  await expect(check()).resolves.toBeUndefined();
});

it.each([
  ["missing timestamp", { observedAt: undefined }, {}],
  ["clock skew over 60 seconds", { observedAt: new Date(now + 60_001).toISOString() }, {}],
  ["submillisecond excess", { observedAt: "2026-12-17T00:06:00.0000001Z" }, {}],
  ["non-UTC offset", { observedAt: "2026-12-17T01:05:00+01:00" }, {}],
  ["invalid day", { observedAt: "2026-11-31T00:05:00Z" }, {}],
  ["expired timestamp", { observedAt: new Date(now - 900001).toISOString() }, {}],
  ["invalid timestamp", { observedAt: "today" }, {}],
  ["date without time", { observedAt: "2026-12-17" }, {}],
  ["short UID", {}, { uid: "a" }],
  ["malformed UID", {}, { uid: "275248ed-3a10-4101-8cfc-21fb3ae08bdg" }],
  ["nil UID", {}, { uid: "00000000-0000-0000-0000-000000000000" }],
  ["duplicate UID", {}, { uid: "ba2428b3-05d4-4735-a807-1f7730c99508" }],
  ["not Ready", {}, { ready: false }],
  ["wrong fingerprint", {}, { fingerprint: digest("other") }],
  ["stale generation", {}, { generation: 1 }],
  ["wrong graph", {}, { version: digest("other") }],
  ["wrong image", {}, { image: "sha256:" + digest("wrong") }],
] as const)("rejects Game readback with %s", async (_, fields, other) => {
  using temp = tempDirectory("game-readback-");
  const { file, evidence, check } = readbackFixture(temp.path);
  using clock = vi.spyOn(Date, "now");
  clock.mockReturnValue(now);
  await writeJson(file, evidence);
  await expect(check()).resolves.toBeUndefined();
  await writeJson(file, {
    ...evidence,
    ...fields,
    pods: [evidence.pods[0], { ...evidence.pods[1], ...other }],
  });
  await expect(check()).rejects.toThrow("readback");
});

const designRole = (name: string) =>
  publisher.replace("refly-test-od-game-artifact-publisher", name);
it.each(designSites)(
  "binds signed Design frames and transitions to $partition only",
  async (site) => {
    using tmp = tempDirectory("design-delivery-");
    const root = tmp.path;
    const exec = fakeArchive(root);
    const store = join(root, "design");
    const registry = join(root, "registry.json");
    const first = join(root, "first");
    const second = join(root, "second");
    const old = await documentHost(first);
    await documentHost(second);
    const design = {
      name: "design",
      serviceUrl: site.service,
      features: { platformSession: true },
    };
    const shared = site.site === "shared-test";
    const products = shared
      ? [
          { name: "game", serviceUrl: overlay.service },
          { name: "motion", serviceUrl: overlay.motion },
          design,
        ]
      : [
          { name: "motion", serviceUrl: session.motionService },
          { name: "game", serviceUrl: gameMount.serviceUrl },
          design,
        ];
    await writeJson(registry, {
      products,
      appDelivery: ["game", "design"],
      designTestPartition: site.partition,
      services: motionRegistry.services,
      gameTestPartition: shared ? overlay.partition : "game-mount-1214",
      sharedSessionCookies: { motion: shared ? "omm_session" : "om_session" },
    });

    const command = (action: string, ...args: string[]) => [
      "scripts/releases/motion-release.ts",
      action,
      "--app",
      "design",
      "--store",
      store,
      "--environment",
      "test",
      ...args,
    ];
    const run = (cmd: string[], override = {}) =>
      exec(
        {
          FIXTURE_SIGNER: "build-test-app",
          FIXTURE_ROLE: designRole(builds.design.publisher),
          ...override,
        },
        cmd,
      );
    const ok = (cmd: string[]) => {
      const result = run(cmd);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      return result.stdout.trim();
    };
    const scope = [
      "--design-test-partition",
      site.partition,
      "--registry",
      registry,
      "--host",
      first,
      "--host",
      second,
    ];
    const prepare = async (label: string) => {
      const dist = join(root, label);
      const product = join(dist, "product");
      const artifact = join(root, label + "-signed");
      const revision = digest("index.html\0" + digest(label) + "\0");
      const frame = join(dist, "frames", revision);
      mkdirSync(frame, { recursive: true });
      mkdirSync(join(product, ".vite"), { recursive: true });
      await writeJson(join(product, ".vite/design.json"), {
        manifest: { ...body.manifest, name: "design" },
        shared: body.shared,
      });
      const entry = label === "b" ? "App.js" : "mounted.js";
      await writeJson(join(product, ".vite/manifest.json"), {
        app: { file: entry, isEntry: true, imports: ["frame"] },
        frame: { file: "chunk.js" },
      });
      await writeJson(join(product, "frame-release.json"), { revision });
      writeFileSync(join(product, entry), 'export { frame } from "./chunk.js";');
      writeFileSync(join(frame, "index.html"), label);
      const sha = label.repeat(40);
      const pack = command("pack", "--source", sha, "--build", dist, "--artifact", artifact);
      writeFileSync(join(product, "chunk.js"), 'export const frame="unknown";');
      expect(run(pack).stderr).toContain("bind its frame revision");
      writeFileSync(join(product, "chunk.js"), 'export const frame="' + revision + '";');
      const version = ok(pack);
      const installCommand = command("install", "--artifact", artifact, "--builder", source);
      expect(run(installCommand, { FIXTURE_SIGNER: "publish-design-test" }).stderr).toContain(
        "provenance",
      );
      expect(run(replaceOption(installCommand, "--builder")).stderr).toContain("builder");
      expect(run(installCommand, { FIXTURE_SOURCE: sha }).stderr).toContain("provenance");
      const html = join(artifact, "frames", revision, "index.html");
      appendFileSync(html, "!");
      expect(run(installCommand).stderr).toContain("frame inventory");
      writeFileSync(html, label);
      expect(run(installCommand, { FIXTURE_REF: "refs/heads/feat/design-other" }).stderr).toContain(
        "provenance",
      );
      const feature = { FIXTURE_REF: "refs/heads/feat/design-gateway" };
      expect(run(installCommand, { ...feature, FIXTURE_SOURCE: sha }).stderr).toContain(
        "provenance",
      );
      expect(run(installCommand, feature).status).toBe(0);
      expect(ok(installCommand)).toBe(version);
      const archive = command(
        "archive",
        ...scope,
        "--source",
        sha,
        "--builder",
        source,
        "--to",
        version,
      );
      expect(run(archive, { FIXTURE_ROLE: publisher }).stderr).toContain(
        "dedicated Test publisher",
      );
      expect(ok(archive)).toBe(version);
      expect(
        readFileSync(
          join(root, "app-releases/test/design", version, "frames", revision, "index.html"),
          "utf8",
        ),
      ).toBe(label);
      return version;
    };
    const stable = await prepare("b");
    const fallback = await prepare("c");
    const args = [...scope, "--table", "refly-test-od-release-pointers", "--region", "us-east-1"];
    const status = command("status", ...args);
    expect(run(replaceOption(status, "--design-test-partition", "design")).status).toBe(1);
    expect(
      run(
        replaceOption(
          status,
          "--design-test-partition",
          designSites.find((other) => other.site !== site.site)?.partition,
        ),
      ).status,
    ).toBe(1);
    expect(run(replaceOption(status, "--region", "us-west-2")).status).toBe(1);
    await using db = await pointerFixture(root, "design", designRole(site.publisher));
    expect(JSON.parse((await db.run(status)).stdout)).toMatchObject({
      app: site.partition,
      generation: 0,
    });
    const change = [...args, "--actor", "operator", "--approval", "review", "--reason", "rotation"];
    const activate = command(
      "activate",
      ...change,
      "--expect-generation",
      "0",
      "--expect",
      "b4",
      "--to",
      stable,
      "--fallback",
      fallback,
    );
    await expect(db.run(replaceOption(activate, "--fallback", stable))).rejects.toMatchObject({
      stderr: expect.stringContaining("distinct"),
    });
    await db.run(activate);
    const pointer = () =>
      JSON.parse(JSON.parse(db.transactions.at(-1)!).TransactItems[0].Put.Item.payload.S);
    expect(pointer()).toMatchObject({
      app: site.partition,
      stable,
      emergencyFallback: fallback,
      hostFingerprint: [old],
    });
    const reader = mountedReader("design", site.partition, async () => pointer());
    expect(await reader()).toMatchObject({ app: "design", stable });
    const wrong = mountedReader("design", site.partition, async () => ({
      ...pointer(),
      app: "design",
    }));
    await expect(wrong()).rejects.toThrow("Missing isolated Design pointer");
    const next = join(root, "next");
    await host(next, "19.2.10");
    const metadata = ".od-motion-host.json";
    const fresh = JSON.parse(readFileSync(join(next, metadata), "utf8")).fingerprint;
    await db.run(
      command(
        "prepare-hosts",
        ...change,
        "--expect-generation",
        "1",
        "--expect",
        stable,
        "--next-host",
        next,
      ),
    );
    expect(pointer().hostFingerprint).toEqual([old, fresh]);
    await host(first, "19.2.10");
    await host(second, "19.2.10");
    const image = "sha256:" + digest("new");
    const receipt = join(root, "image.txt");
    const readback = join(root, "pods.json");
    writeFileSync(
      receipt,
      [
        "Design gateway " + image,
        "Platform " + source,
        "Motion " + source,
        "Host SHA-256 " + digest(readFileSync(join(first, metadata))),
        "Host fingerprint " + fresh,
      ].join("\n"),
    );
    const finish = command(
      "finish-hosts",
      ...change,
      "--expect-generation",
      "2",
      "--expect",
      stable,
      "--image",
      image,
      "--image-receipt",
      receipt,
      "--readback",
      readback,
    );
    const proof = {
      partition: "test#" + site.partition,
      observedAt: new Date().toISOString(),
      drained: true,
      pods: [1, 2].map(() => ({
        uid: randomUUID(),
        ready: true,
        version: stable,
        generation: 2,
        image,
        fingerprint: fresh,
      })),
    };
    await writeJson(readback, { ...proof, partition: "test#design" });
    await expect(db.run(finish)).rejects.toMatchObject({
      stderr: expect.stringContaining("readback"),
    });
    await writeJson(readback, proof);
    await db.run(finish);
    expect(pointer()).toMatchObject({ generation: 3, hostFingerprint: [fresh] });
    await expect(db.run(activate)).rejects.toMatchObject({
      stderr: expect.stringContaining("changed"),
    });
    await db.run(
      command(
        "activate",
        ...change,
        "--expect-generation",
        "3",
        "--expect",
        stable,
        "--to",
        fallback,
        "--fallback",
        stable,
      ),
    );
    expect(pointer()).toMatchObject({ generation: 4, stable: fallback, emergencyFallback: stable });
    expect(db.transactions).toHaveLength(4);
  },
  30000,
);
