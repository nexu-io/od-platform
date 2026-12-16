import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { production } from "../../registry/production-release.ts";
import { archiveClient } from "./archive-client.ts";
import { fileSha256 } from "./gateway-inventory.ts";
import { tempDirectory } from "./temp-directory.ts";

afterEach(() => vi.unstubAllEnvs());

it("verifies production readback bytes and requires a matching stored SHA-256", async () => {
  using temp = tempDirectory("od-checksum-");
  const file = join(temp.path, "object");
  await writeFile(file, "hello");
  const hash = fileSha256(file);
  const checksum = Buffer.from(hash, "hex").toString("base64");
  await writeFile(
    join(temp.path, "aws"),
    `#!${process.execPath}
const {writeFileSync}=require("node:fs");
const assert=require("node:assert/strict");
const args=process.argv.slice(2);
const option=name=>args[args.indexOf(name)+1];
assert.equal(option("--expected-bucket-owner"),"${production.account}");
assert.equal(option("--bucket"),"${production.bucket}");
assert.equal(option("--checksum-mode"),"ENABLED");
assert.equal(option("--query"),"ChecksumSHA256");
assert.equal(option("s3api"),"get-object");
writeFileSync(args.at(-1),process.env.BYTES);
console.log(process.env.CHECKSUM);
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", temp.path);
  vi.stubEnv("BYTES", "hello");
  const client = archiveClient(
    "Production",
    production.account,
    production.region,
    production.bucket,
  );
  const read = () => client.object("app-releases/prod/game/object", file, hash, false);
  for (const bad of ["None", "", "invalid"]) {
    vi.stubEnv("CHECKSUM", bad);
    await expect(read()).rejects.toThrow("checksum missing or mismatched");
  }
  vi.stubEnv("CHECKSUM", checksum);
  await expect(read()).resolves.toBeUndefined();
  vi.stubEnv("BYTES", "different");
  await expect(read()).rejects.toThrow("digest mismatch");
});
