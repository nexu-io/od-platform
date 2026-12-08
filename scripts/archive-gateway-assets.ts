import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { HASHED_ASSET } from "../registry/shell-assets.ts";

import { assetArchiveBucket as bucket, assetArchiveRegion as region } from "./lib/env.ts";

const exec = promisify(execFile);
const assets = process.argv[2];
if (!assets || !bucket || !region) {
  throw new Error(
    "Expected an assets directory, OD_ASSET_ARCHIVE_BUCKET and OD_ASSET_ARCHIVE_REGION",
  );
}

const destination = { bucket, region };
const files = await readdir(assets, { withFileTypes: true });
const hashed = files.filter((file) => file.isFile() && HASHED_ASSET.test(`/assets/${file.name}`));
if (!hashed.length) throw new Error("The published gateway image contains no hashed shell assets");
if (hashed.length !== files.length) {
  console.log(`Skipping ${files.length - hashed.length} entries without an immutable asset key`);
}

let uploaded = 0;
let existing = 0;
for (let start = 0; start < hashed.length; start += 8) {
  const results = await Promise.allSettled(
    hashed.slice(start, start + 8).map(async ({ name }) => {
      try {
        await exec("aws", [
          "--no-cli-pager",
          "--region",
          destination.region,
          "--cli-connect-timeout",
          "5",
          "--cli-read-timeout",
          "30",
          "s3api",
          "put-object",
          "--bucket",
          destination.bucket,
          "--key",
          `assets/${name}`,
          "--body",
          join(assets, name),
          "--if-none-match",
          "*",
        ]);
        uploaded += 1;
      } catch (error) {
        if (
          error instanceof Error &&
          "stderr" in error &&
          typeof error.stderr === "string" &&
          /\(PreconditionFailed\).*PutObject/.test(error.stderr)
        ) {
          existing += 1;
          return;
        }
        throw error;
      }
    }),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}
console.log(`Gateway asset archive complete: ${uploaded} written, ${existing} already present`);
