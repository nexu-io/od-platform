import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MOTION_PRODUCT,
  MOTION_RELEASES_PATH,
  isReleaseVersion,
} from "../registry/motion-delivery.ts";
import { missingSentryConfig } from "./lib/env.ts";
import { bindSymbols, isWithin, sha256 } from "./lib/symbol-manifest.ts";
import {
  manifestMetadata,
  matchesRelease,
  receiptWarnings,
  warnSymbols,
  type SymbolRelease,
  type UploadReceipt,
} from "./lib/symbol-receipt.ts";

const { values } = parseArgs({
  options: {
    stage: { type: "string" },
    "manifest-hash-output": { type: "string" },
    public: { type: "string" },
    receipt: { type: "string" },
    product: { type: "string" },
    digest: { type: "string" },
    source: { type: "string" },
    "motion-source": { type: "string" },
    snapshot: { type: "string" },
    bucket: { type: "string" },
    attempt: { type: "string" },
    "sentry-upload": { type: "boolean" },
  },
});

function command(file: string, args: string[], timeout: number) {
  return spawnSync(file, args, { stdio: "ignore", timeout }).status === 0;
}

function put(bucket: string, key: string, file: string) {
  return command(
    "aws",
    [
      "s3api",
      "put-object",
      "--bucket",
      bucket,
      "--key",
      key,
      "--body",
      file,
      "--if-none-match",
      "*",
    ],
    120_000,
  );
}

function uploadSentry(stage: string, release: string, prefix: string): UploadReceipt["sentry"] {
  if (!values["sentry-upload"]) return "skipped";
  const missing = missingSentryConfig();
  if (missing.length) {
    console.warn(`Symbol upload warning: missing Sentry configuration: ${missing.join(", ")}`);
    return "not-configured";
  }
  return command(
    "npx",
    [
      "--yes",
      "--package",
      "@sentry/cli@2.58.6",
      "sentry-cli",
      "sourcemaps",
      "upload",
      "--release",
      release,
      "--url-prefix",
      prefix,
      "--no-rewrite",
      "--validate",
      "--strict",
      "--wait",
      stage,
    ],
    180_000,
  )
    ? "uploaded"
    : "failed";
}

function verify(
  stage: string,
  publicDir: string,
  expected: SymbolRelease,
): Pick<UploadReceipt, "manifest" | "manifestSha256" | "verification"> {
  const absent = {
    manifest: null,
    manifestSha256: null,
    verification: "missing-metadata",
  } as const;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(stage, "manifest.json"), "utf8"));
  } catch {
    return absent;
  }
  if (!manifestMetadata(raw)) return absent;
  try {
    const manifest = bindSymbols(stage, publicDir, expected.digest, values.snapshot);
    if (!manifestMetadata(manifest) || !matchesRelease(manifest, expected)) return absent;
    return { manifest, manifestSha256: sha256(JSON.stringify(manifest)), verification: "verified" };
  } catch {
    return {
      manifest: raw,
      manifestSha256: sha256(JSON.stringify(raw)),
      verification: "map-mismatch",
    };
  }
}

const { stage, receipt: path, product, digest, source, bucket, attempt } = values;
if (
  !stage ||
  !values.public ||
  !path ||
  !(product === "shell" || product === MOTION_PRODUCT) ||
  !digest ||
  !(product === "shell" ? /^sha256:[a-f0-9]{64}$/.test(digest) : isReleaseVersion(digest)) ||
  !source ||
  !/^[a-f0-9]{40}$/.test(source) ||
  (bucket && (!attempt || !/^\d+\.\d+$/.test(attempt)))
) {
  throw new Error("Specify private stage, public tree, receipt path and release tuple");
}

if (
  [stage, path, path + ".tar.gz"].some((file) =>
    isWithin(resolve(values.public!), resolve(file)),
  ) ||
  isWithin(resolve(stage), resolve(path))
) {
  throw new Error(
    "Symbol stage and receipt must stay outside public trees, and receipts outside staging",
  );
}
const expected: SymbolRelease = {
  product,
  digest,
  source,
  ...(values["motion-source"] !== undefined && {
    motionSource: values["motion-source"] === "none" ? null : values["motion-source"],
  }),
};
process.umask(0o077);
const verification = verify(stage, values.public, expected);
const relativeKey = `${product}/${digest}/${attempt}`;
const archive = path + ".tar.gz";
const result: UploadReceipt = {
  schema: 1,
  release: { product, digest, source },
  ...verification,
  sentry:
    verification.verification === "verified" && verification.manifest?.release.name
      ? uploadSentry(
          stage,
          verification.manifest.release.name,
          product === "shell" ? "~/" : `~${MOTION_RELEASES_PATH}${digest}/`,
        )
      : "skipped",
  archiveSha256: null,
};
if (
  bucket &&
  verification.verification === "verified" &&
  command("tar", ["-czf", archive, "-C", stage, "."], 120_000) &&
  put(bucket, `releases/${relativeKey}/symbols.tar.gz`, archive)
) {
  result.archiveSha256 = sha256(readFileSync(archive));
}
writeFileSync(path, JSON.stringify(result, null, 2) + "\n", { mode: 0o600, flag: "wx" });
if (values["manifest-hash-output"] && result.verification === "verified" && result.manifestSha256) {
  writeFileSync(values["manifest-hash-output"], `manifest_hash=${result.manifestSha256}\n`, {
    flag: "a",
  });
}
const warnings = receiptWarnings(result, expected);
if (bucket && !put(bucket, `receipts/${relativeKey}/receipt.json`, path))
  warnings.push("receipt-not-archived");
warnSymbols(expected, warnings);
console.log(
  `Symbol upload audit: ${product}@${digest}: ${warnings.length ? warnings.join(", ") : "uploaded"}`,
);
