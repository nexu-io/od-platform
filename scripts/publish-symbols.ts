import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MOTION_PRODUCT,
  MOTION_RELEASES_PATH,
  isReleaseVersion,
} from "../registry/motion-delivery.ts";
import { missingSentryConfig, symbolToolEnv } from "./lib/env.ts";
import { bindSymbols, isWithin, sha256 } from "./lib/symbol-manifest.ts";
import {
  manifestMetadata,
  matchesRelease,
  matchesReleaseSource,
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
    "sentry-cli": { type: "string" },
  },
});

function command(
  file: string,
  args: string[],
  timeout: number,
  tool: Parameters<typeof symbolToolEnv>[0],
) {
  return spawnSync(file, args, { stdio: "ignore", timeout, env: symbolToolEnv(tool) }).status === 0;
}

function put(bucket: string, key: string, file: string) {
  return command(
    "aws",
    [
      "s3api",
      "put-object",
      "--cli-connect-timeout",
      "10",
      "--cli-read-timeout",
      "60",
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
    "aws",
  );
}

function uploadSentry(stage: string, release: string, prefix: string): UploadReceipt["sentry"] {
  if (!values["sentry-upload"]) return "skipped";
  const missing = missingSentryConfig();
  if (missing.length) {
    console.warn(`Symbol upload warning: missing Sentry configuration: ${missing.join(", ")}`);
    return "not-configured";
  }
  const cli = resolve(
    values["sentry-cli"] ?? join(import.meta.dirname, "../apps/shell/node_modules/.bin/sentry-cli"),
  );
  const version = spawnSync(cli, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
    env: symbolToolEnv("archive"),
  });
  if (version.status !== 0 || version.stdout.trim() !== "sentry-cli 2.58.6") return "failed";
  return command(
    cli,
    [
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
    "sentry",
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
  if (
    !manifestMetadata(raw) ||
    (values.snapshot !== undefined && !/^[\w.-]{1,128}$/.test(values.snapshot))
  )
    return absent;
  if (
    !matchesReleaseSource(raw, expected) ||
    (raw.release.digest === null ? raw.release.name !== null : !matchesRelease(raw, expected))
  ) {
    return {
      manifest: raw,
      manifestSha256: sha256(JSON.stringify(raw)),
      verification: "release-mismatch",
    };
  }
  try {
    const manifest = bindSymbols(stage, publicDir, expected.digest, values.snapshot);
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
  isWithin(resolve(stage), resolve(path)) ||
  isWithin(resolve(stage), resolve(values.public))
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
const archive = path + ".tar.gz";
if (existsSync(archive)) throw new Error("Symbol archive output already exists");
closeSync(openSync(path, "wx", 0o600));
const verification = verify(stage, values.public, expected);
const relativeKey = `${product}/${digest}/${attempt}`;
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
  command("tar", ["-czf", archive, "-C", stage, "."], 120_000, "archive") &&
  put(bucket, `releases/${relativeKey}/symbols.tar.gz`, archive)
) {
  result.archiveSha256 = sha256(readFileSync(archive));
}
writeFileSync(path, JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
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
