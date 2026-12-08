import { addAbortSignal, Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { GetObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { getMimeType } from "hono/utils/mime";
import { IMMUTABLE_ASSET_CACHE } from "../../../registry/shell-assets.ts";

import { readArchiveSettings } from "./env.ts";

const timeoutMs = 5_000;
const concurrencyLimit = 16;

export type AssetArchive = (request: Request, path: string) => Promise<Response>;

export function readAssetArchive(): AssetArchive | undefined {
  const settings = readArchiveSettings();
  if (!settings) return;
  const { bucket, region, roleArn, webIdentityTokenFile } = settings;
  const requestHandler = {
    connectionTimeout: 1_000,
    requestTimeout: timeoutMs,
    throwOnRequestTimeout: true,
  };
  const client = new S3Client({
    region,
    credentials: fromTokenFile({
      roleArn,
      webIdentityTokenFile,
      clientConfig: { region, maxAttempts: 1, requestHandler },
    }),
    maxAttempts: 1,
    requestHandler,
  });
  return createAssetArchive(client, bucket);
}

function report(outcome: string) {
  console.log(JSON.stringify({ metric: "od.gateway.asset_archive", outcome }));
}

function unavailable(outcome: string, status = 503) {
  report(outcome);
  return new Response(status === 404 ? "404 Not Found" : "Asset archive unavailable", {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function createAssetArchive(client: S3Client, bucket: string): AssetArchive {
  let active = 0;
  return async (request, path) => {
    if (active >= concurrencyLimit) return unavailable("saturated");
    active += 1;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([request.signal, deadline]);
    let streaming = false;
    try {
      const { Body, ContentLength } = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: path.slice(1) }),
        { abortSignal: signal },
      );
      if (!(Body instanceof Readable)) return unavailable("invalid_body");
      addAbortSignal(signal, Body);
      const headers = new Headers({
        "Cache-Control": IMMUTABLE_ASSET_CACHE,
        "Content-Type": getMimeType(path) || "application/octet-stream",
        "Server-Timing": 'odAssetArchive;desc="hit"',
      });
      if (ContentLength !== undefined) headers.set("Content-Length", String(ContentLength));
      if (request.method === "HEAD") {
        Body.destroy();
        report("hit");
        return new Response(null, { headers });
      }
      streaming = true;
      void finished(Body, { cleanup: true })
        .then(
          () => report("hit"),
          () =>
            report(
              deadline.aborted ? "timeout" : request.signal.aborted ? "aborted" : "stream_error",
            ),
        )
        .finally(() => {
          active -= 1;
        });
      return new Response(
        Readable.toWeb(Body, {
          strategy: {
            highWaterMark: Body.readableHighWaterMark,
            size: (chunk: Uint8Array) => chunk.byteLength,
          },
        }) as ReadableStream<Uint8Array>,
        { headers },
      );
    } catch (error) {
      if (deadline.aborted) return unavailable("timeout");
      if (request.signal.aborted) return unavailable("aborted");
      const status =
        error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined;
      if (status === 404) return unavailable("miss", 404);
      if (status === 403) return unavailable("missing_or_denied", 404);
      return unavailable("error");
    } finally {
      if (!streaming) active -= 1;
    }
  };
}
