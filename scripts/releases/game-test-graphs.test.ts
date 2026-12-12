import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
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
  return (overrides = {}) =>
    spawnSync(
      process.execPath,
      ["scripts/releases/game-test-archive.ts", join(root, "build"), source],
      {
        encoding: "utf8",
        env: {
          PATH: `${root}:${fixtures}:${dirname(process.execPath)}:/usr/bin:/bin`,
          FIXTURE_SIGNER: signer,
          FIXTURE_SOURCE: source,
          FIXTURE_ROLE: publisher,
          AWS_ACCESS_KEY_ID: "fixture",
          AWS_SECRET_ACCESS_KEY: "fixture",
          AWS_SESSION_TOKEN: "fixture",
          ...overrides,
        },
      },
    );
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
    "dedicated Test Game",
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
