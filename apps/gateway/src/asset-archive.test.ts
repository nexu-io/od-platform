import { S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { afterEach, expect, it, vi } from "vitest";
import { readAssetArchive } from "./asset-archive.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  ["NoSuchKey", 404, 404, "miss"],
  ["AccessDenied", 403, 404, "missing_or_denied"],
  ["NoSuchBucket", 404, 503, "error"],
  ["SignatureDoesNotMatch", 403, 503, "error"],
])("classifies S3 %s", async (name, upstreamStatus, status, outcome) => {
  vi.stubEnv("OD_ASSET_ARCHIVE_BUCKET", "fixture-bucket");
  vi.stubEnv("OD_ASSET_ARCHIVE_REGION", "us-east-1");
  vi.stubEnv("AWS_ROLE_ARN", "arn:aws:iam::000000000000:role/test-role");
  vi.stubEnv("AWS_WEB_IDENTITY_TOKEN_FILE", "/identity");
  vi.spyOn(S3Client.prototype, "send").mockRejectedValueOnce(
    new S3ServiceException({
      name,
      $fault: "client",
      $metadata: { httpStatusCode: upstreamStatus },
    }),
  );
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const lookup = readAssetArchive();
  const path = "/assets/fixture-ABCDEFGH.js";
  const response = await lookup?.(new Request(`https://gateway.test${path}`), path);
  expect(response?.status).toBe(status);
  expect(response?.headers.get("cache-control")).toBe("no-store");
  expect(log).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ metric: "od.gateway.asset_archive", outcome }),
  );
});
