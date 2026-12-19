import { production } from "../../../registry/production-release.ts";
import { addAbortSignal, PassThrough, Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { GetObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { isAppArchivePath } from "./app-artifact-archive.ts";
import { HASHED_ASSET } from "../../../registry/shell-assets.ts";
import {
  archiveScheduler,
  type ArchiveFlight,
  type ArchiveObservation,
  type ArchiveReader,
} from "./archive-scheduler.ts";
import { assetMimeType, setAssetHeaders } from "./asset-headers.ts";
import { readArchiveSettings } from "./env.ts";

export type AssetArchive = (request: Request, path: string) => Promise<Response>;

export function readAssetArchive(appPrefix?: string): AssetArchive | undefined {
  const settings = readArchiveSettings();
  if (!settings) return;
  const { region, webIdentityTokenFile, readTimeoutMs, appArchive } = settings;
  if ((appPrefix === production.prefix) !== Boolean(appArchive))
    throw new Error("Production app archive requires explicit production delivery");
  const requestHandler = {
    connectionTimeout: 1_000,
    requestTimeout: readTimeoutMs,
    throwOnRequestTimeout: true,
  };
  const reader = ({ bucket, roleArn }: { bucket: string; roleArn: string }) => ({
    bucket,
    client: new S3Client({
      region,
      credentials: fromTokenFile({
        roleArn,
        webIdentityTokenFile,
        clientConfig: { region, maxAttempts: 1, requestHandler },
      }),
      maxAttempts: 1,
      requestHandler,
    }),
  });
  const shell = reader(settings);
  const apps = appArchive && reader(appArchive);
  const archive = archiveScheduler(
    settings,
    (flight, close) => {
      const { client, bucket } =
        apps && flight.path.startsWith("/" + production.prefix) ? apps : shell;
      return serveFlight(client, bucket, readTimeoutMs, flight, close);
    },
    unavailable,
    report,
  );
  return (request, path) =>
    HASHED_ASSET.test(path) || (appPrefix && isAppArchivePath(path, appPrefix))
      ? archive(request, path)
      : Promise.resolve(unavailable(404));
}

function report(outcome: string, observation: ArchiveObservation) {
  console.log(JSON.stringify({ metric: "od.gateway.asset_archive", outcome, ...observation }));
}

function unavailable(status = 503) {
  return new Response(status === 404 ? "404 Not Found" : "Asset archive unavailable", {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function rejectReaders(flight: ArchiveFlight, outcome: string, status = 503) {
  for (const reader of flight.readers) {
    reader.report(outcome);
    reader.respond(unavailable(status));
    reader.release();
  }
}

function classify(error: unknown): [string, number] {
  if (error instanceof S3ServiceException) {
    if (error.name === "NoSuchKey") return ["miss", 404];
    if (error.name === "AccessDenied") return ["missing_or_denied", 404];
  }
  return ["error", 503];
}

async function serveFlight(
  client: S3Client,
  bucket: string,
  readTimeoutMs: number,
  flight: ArchiveFlight,
  close: () => void,
) {
  const deadline = AbortSignal.timeout(readTimeoutMs);
  const signal = AbortSignal.any([flight.controller.signal, deadline]);
  function expire() {
    close();
    rejectReaders(flight, "timeout");
  }
  deadline.addEventListener("abort", expire, { once: true });
  try {
    const prod = bucket === production.bucket && flight.path.startsWith("/" + production.prefix);
    const { Body, ContentLength, ChecksumSHA256 } = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: flight.path.slice(1),
        ...(prod && { ExpectedBucketOwner: production.account, ChecksumMode: "ENABLED" as const }),
      }),
      { abortSignal: signal },
    );
    close();
    deadline.removeEventListener("abort", expire);
    if (!(Body instanceof Readable)) {
      rejectReaders(flight, "invalid_body");
      return;
    }
    if (signal.aborted) {
      Body.destroy();
      return;
    }
    const headers = new Headers({
      "Server-Timing": 'odAssetArchive;desc="hit"',
    });
    if (prod && ChecksumSHA256) headers.set("x-amz-checksum-sha256", ChecksumSHA256);
    setAssetHeaders(headers, assetMimeType(flight.path) || "application/octet-stream");
    if (ContentLength !== undefined) headers.set("Content-Length", String(ContentLength));
    await streamReaders(flight, Body, headers, deadline, signal);
  } catch (error) {
    const [outcome, status] = deadline.aborted ? (["timeout", 503] as const) : classify(error);
    rejectReaders(flight, outcome, status);
  } finally {
    deadline.removeEventListener("abort", expire);
  }
}

async function streamReaders(
  flight: ArchiveFlight,
  body: Readable,
  headers: Headers,
  deadline: AbortSignal,
  signal: AbortSignal,
) {
  const sourceDone = finished(body, { cleanup: true });
  addAbortSignal(signal, body);
  const streams = [];
  if (body.getMaxListeners()) body.setMaxListeners(body.getMaxListeners() + flight.readers.size);
  for (const reader of flight.readers) {
    if (reader.request.method === "HEAD") {
      reader.respond(new Response(null, { headers }));
      reader.report("hit");
      reader.release();
    } else {
      streams.push(streamReader(reader, body, headers, deadline));
    }
  }
  if (!streams.length) body.destroy();
  try {
    await sourceDone;
  } catch (error) {
    for (const { stream } of streams) {
      stream.destroy(error instanceof Error ? error : new Error("Archive stream failed"));
    }
  }
  await Promise.all(streams.map(({ done }) => done));
}

function streamReader(
  reader: ArchiveReader,
  body: Readable,
  headers: Headers,
  deadline: AbortSignal,
) {
  // Node pipe backpressures the shared source instead of buffering an unbounded tee branch.
  const stream = new PassThrough();
  const signal = AbortSignal.any([reader.request.signal, deadline]);
  const done = finished(stream, { cleanup: true })
    .then(
      () => reader.report("hit"),
      () =>
        reader.report(
          deadline.aborted ? "timeout" : reader.request.signal.aborted ? "aborted" : "stream_error",
        ),
    )
    .finally(reader.release);
  addAbortSignal(signal, stream);
  reader.respond(
    new Response(
      Readable.toWeb(stream, {
        strategy: {
          highWaterMark: stream.readableHighWaterMark,
          size: (chunk: Uint8Array) => chunk.byteLength,
        },
      }) as ReadableStream<Uint8Array>,
      { headers },
    ),
  );
  body.pipe(stream);
  return { stream, done };
}
