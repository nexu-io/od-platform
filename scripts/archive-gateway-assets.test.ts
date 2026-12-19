import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fileSha256 } from "./lib/gateway-inventory.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const release = `sha256:${"a".repeat(64)}`;
const key = "assets/chunk-ABCDEFGH.js";
const manifestKey = `assets/.od-releases/${release}/manifest.json`;
const script = join(import.meta.dirname, "archive-gateway-assets.ts");

function fixture(root: string, prefix = "") {
  const image = join(root, "image");
  const bucket = join(root, "bucket");
  const log = join(root, "calls");
  mkdirSync(join(image, "assets"), { recursive: true });
  writeFileSync(join(image, key), "export default 1;");
  const sha256 = fileSha256(join(image, key));
  const inventory = { schema: 1, assets: { [key]: sha256 } };
  writeFileSync(join(image, "release-manifest.json"), JSON.stringify(inventory));
  mkdirSync(join(bucket, prefix, "assets", ".od-releases", release), { recursive: true });
  writeFileSync(
    join(root, "aws"),
    `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const operation = args[args.indexOf("s3api") + 1];
const key = option("--key");
const object = path.join(process.env.FIXTURE_BUCKET, key);
fs.appendFileSync(process.env.FIXTURE_LOG, operation + " " + key + "\\n");
assert.equal(option("--bucket"), "fixture");
if (operation === "put-object") {
  assert.equal(option("--if-none-match"), "*");
  if (process.env.PUT_ERROR) {
    console.error("An error occurred (" + process.env.PUT_ERROR + ") when calling the PutObject operation");
    process.exit(1);
  }
  if (fs.existsSync(object)) {
    console.error("An error occurred (PreconditionFailed) when calling the PutObject operation");
    process.exit(1);
  }
  fs.copyFileSync(option("--body"), object, fs.constants.COPYFILE_EXCL);
} else if (operation === "get-object") {
  if (process.env.GET_ERROR) {
    console.error("An error occurred (AccessDenied) when calling the GetObject operation");
    process.exit(1);
  }
  fs.copyFileSync(object, args.at(-1));
} else {
  process.exit(2);
}
`,
    { mode: 0o755 },
  );
  return {
    object: join(bucket, prefix, key),
    manifest: join(bucket, prefix, manifestKey),
    sha256,
    inventory,
    calls: () => readFileSync(log, "utf8").trim().split("\n"),
    run: (errors?: { GET_ERROR?: string; PUT_ERROR?: string }) =>
      spawnSync(process.execPath, [script, image, release, ...(prefix ? ["--fixed-design"] : [])], {
        env: {
          PATH: `${root}:/usr/bin:/bin`,
          OD_ASSET_ARCHIVE_BUCKET: "fixture",
          OD_ASSET_ARCHIVE_REGION: "us-east-1",
          FIXTURE_BUCKET: bucket,
          FIXTURE_LOG: log,
          ...errors,
        },
        encoding: "utf8",
      }),
  };
}

it("conditionally creates assets and the release manifest, then verifies both on replay", () => {
  using dir = tempDirectory("gateway-archive-test-");
  const archive = fixture(dir.path);
  const first = archive.run();
  expect(first.stderr).toBe("");
  expect(first.status).toBe(0);
  expect(first.stdout).toContain("1 assets written, 0 already present");
  expect(fileSha256(archive.object)).toBe(archive.sha256);
  expect(JSON.parse(readFileSync(archive.manifest, "utf8"))).toEqual({
    ...archive.inventory,
    releaseId: release,
  });
  const replay = archive.run();
  expect(replay.stderr).toBe("");
  expect(replay.status).toBe(0);
  expect(replay.stdout).toContain("0 assets written, 1 already present and verified");
  expect(archive.calls()).toEqual([
    `put-object ${key}`,
    `put-object ${manifestKey}`,
    `put-object ${key}`,
    `get-object ${key}`,
    `put-object ${manifestKey}`,
    `get-object ${manifestKey}`,
  ]);
});

it("fails on a conflicting asset with different bytes before publishing its manifest", () => {
  using dir = tempDirectory("gateway-archive-test-");
  const archive = fixture(dir.path);
  writeFileSync(archive.object, "export default 2;");
  const result = archive.run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    `Archive digest mismatch for ${key}: expected ${archive.sha256}, got ${fileSha256(archive.object)}`,
  );
  expect(readFileSync(archive.object, "utf8")).toBe("export default 2;");
  expect(existsSync(archive.manifest)).toBe(false);
  expect(archive.calls()).toEqual([`put-object ${key}`, `get-object ${key}`]);
});

it("fails on a conflicting manifest with different bytes", () => {
  using dir = tempDirectory("gateway-archive-test-");
  const archive = fixture(dir.path);
  writeFileSync(archive.manifest, "{}");
  const result = archive.run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Archive digest mismatch for ${manifestKey}`);
  expect(readFileSync(archive.manifest, "utf8")).toBe("{}");
  expect(archive.calls()).toEqual([
    `put-object ${key}`,
    `put-object ${manifestKey}`,
    `get-object ${manifestKey}`,
  ]);
});

it("fails closed if a conflicting asset cannot be read", () => {
  using dir = tempDirectory("gateway-archive-test-");
  const archive = fixture(dir.path);
  writeFileSync(archive.object, "export default 1;");
  const result = archive.run({ GET_ERROR: "1" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("(AccessDenied) when calling the GetObject operation");
  expect(existsSync(archive.manifest)).toBe(false);
  expect(archive.calls()).toEqual([`put-object ${key}`, `get-object ${key}`]);
});

it.each(["AccessDenied", "ConditionalRequestConflict"])(
  "does not swallow PutObject %s",
  (error) => {
    using dir = tempDirectory("gateway-archive-test-");
    const archive = fixture(dir.path);
    const result = archive.run({ PUT_ERROR: error });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`(${error}) when calling the PutObject operation`);
    expect(existsSync(archive.manifest)).toBe(false);
    expect(archive.calls()).toEqual([`put-object ${key}`]);
  },
);

const fixed = "fixed-design-shell/test/c2c008bf3afd1cfe26bc81d0f63aaa53638b1a9f/";
it("reads back new fixed Design objects and verifies replays under the same isolated prefix", () => {
  using dir = tempDirectory("fixed-archive-");
  const archive = fixture(dir.path, fixed);
  expect(archive.run().status).toBe(0);
  expect(archive.run().status).toBe(0);
  const pass = [key, manifestKey].flatMap((path) => [
    "put-object " + fixed + path,
    "get-object " + fixed + path,
  ]);
  expect(archive.calls()).toEqual([...pass, ...pass]);
  expect(fileSha256(archive.object)).toBe(archive.sha256);
  expect(JSON.parse(readFileSync(archive.manifest, "utf8")).releaseId).toBe(release);
});

it("withholds the isolated manifest when readback of a new asset fails", () => {
  using dir = tempDirectory("fixed-archive-");
  const archive = fixture(dir.path, fixed);
  expect(archive.run({ GET_ERROR: "1" }).status).toBe(1);
  expect(existsSync(archive.manifest)).toBe(false);
});
