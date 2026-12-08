import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { type GetObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMMUTABLE_ASSET_CACHE } from "../../../registry/shell-assets.ts";
import { createGateway } from "./app.ts";
import { readAssetArchive } from "./asset-archive.ts";
import { readArchiveSettings } from "./env.ts";

beforeEach(() => {
  vi.stubEnv("OD_ASSET_ARCHIVE_BUCKET", "fixture-bucket");
  vi.stubEnv("OD_ASSET_ARCHIVE_REGION", "us-east-1");
  vi.stubEnv("AWS_ROLE_ARN", "arn:aws:iam::000000000000:role/test-role");
  vi.stubEnv("AWS_WEB_IDENTITY_TOKEN_FILE", "/identity");
  vi.stubEnv("OD_ASSET_ARCHIVE_CONCURRENCY", undefined);
  vi.stubEnv("OD_ASSET_ARCHIVE_QUEUE_LIMIT", undefined);
  vi.stubEnv("OD_ASSET_ARCHIVE_QUEUE_TIMEOUT_MS", undefined);
  vi.stubEnv("OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function lookup() {
  const archive = readAssetArchive()!;
  return (key: string, init?: RequestInit) => {
    const path = `/assets/${key}-ABCDEFGH.js`;
    return archive(new Request(`https://gateway.test${path}`, init), path);
  };
}

function metrics() {
  return vi.mocked(console.log).mock.calls.map(([message]) => JSON.parse(message).outcome);
}

function limits(concurrency: number, queue: number) {
  vi.stubEnv("OD_ASSET_ARCHIVE_CONCURRENCY", String(concurrency));
  vi.stubEnv("OD_ASSET_ARCHIVE_QUEUE_LIMIT", String(queue));
}

function mockSend() {
  const client = S3Client.prototype as unknown as {
    send: (
      command: GetObjectCommand,
      options: { abortSignal: AbortSignal },
    ) => Promise<{ Body: Readable; ContentLength?: number }>;
  };
  return vi.spyOn(client, "send");
}

function body(text: string) {
  const bytes = Buffer.from(text);
  return { Body: Readable.from([bytes]), ContentLength: bytes.length };
}

async function expectUnavailable(response: Response, status = 503) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
}

it.each([
  ["NoSuchKey", 404, 404, "miss"],
  ["AccessDenied", 403, 404, "missing_or_denied"],
  ["NoSuchBucket", 404, 503, "error"],
  ["SignatureDoesNotMatch", 403, 503, "error"],
])("classifies S3 %s", async (name, upstreamStatus, status, outcome) => {
  mockSend().mockRejectedValueOnce(
    new S3ServiceException({
      name,
      $fault: "client",
      $metadata: { httpStatusCode: upstreamStatus },
    }),
  );
  await expectUnavailable(await lookup()("fixture"), status);
  expect(console.log).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ metric: "od.gateway.asset_archive", outcome }),
  );
});

describe("archive scheduling", () => {
  it("starts requests immediately below the concurrency limit", async () => {
    limits(3, 2);
    const send = mockSend().mockImplementation(async () => body("fixture"));
    const get = lookup();
    const requests = [get("first"), get("second")];
    expect(send).toHaveBeenCalledTimes(2);
    const responses = await Promise.all(requests);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(await Promise.all(responses.map((response) => response.text()))).toEqual([
      "fixture",
      "fixture",
    ]);
    await vi.waitFor(() => expect(metrics()).toEqual(["hit", "hit"]));
  });

  it("queues FIFO, holds the slot during streaming, and rejects only excess requests", async () => {
    limits(1, 2);
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async (command: GetObjectCommand) => body(command.input.Key!));
    const get = lookup();
    const first = await get("first");
    const second = get("second");
    const third = get("third");
    await expectUnavailable(await get("fourth"));
    expect(send).toHaveBeenCalledTimes(1);
    source.end("first");
    expect(await first.text()).toBe("first");
    expect(await (await second).text()).toBe("assets/second-ABCDEFGH.js");
    expect(await (await third).text()).toBe("assets/third-ABCDEFGH.js");
    expect(send.mock.calls.map(([command]) => command.input.Key)).toEqual([
      "assets/first-ABCDEFGH.js",
      "assets/second-ABCDEFGH.js",
      "assets/third-ABCDEFGH.js",
    ]);
    await vi.waitFor(() => expect(metrics()).toEqual(["saturated", "hit", "hit", "hit"]));
  });

  it("expires queued requests without starting an S3 read, then reuses capacity", async () => {
    limits(1, 1);
    vi.stubEnv("OD_ASSET_ARCHIVE_QUEUE_TIMEOUT_MS", "25");
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async () => body("next"));
    const get = lookup();
    const first = await get("first");
    await expectUnavailable(await get("expired"));
    expect(send).toHaveBeenCalledTimes(1);
    const next = get("next");
    source.end("first");
    expect(await first.text()).toBe("first");
    expect(await (await next).text()).toBe("next");
    await vi.waitFor(() => expect(metrics()).toEqual(["queue_timeout", "hit", "hit"]));
  });

  it("removes disconnected queued requests and does not send them to S3", async () => {
    limits(1, 1);
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async () => body("next"));
    const get = lookup();
    const first = await get("first");
    const controller = new AbortController();
    const cancelled = get("cancelled", { signal: controller.signal });
    controller.abort();
    await expectUnavailable(await cancelled);
    const next = get("next");
    source.end("first");
    expect(await first.text()).toBe("first");
    expect(await (await next).text()).toBe("next");
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["aborted", "hit", "hit"]));
  });

  it("coalesces same-key queued requests", async () => {
    limits(1, 2);
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async () => body("shared"));
    const get = lookup();
    const first = await get("first");
    const queued = get("shared");
    const duplicate = get("shared");
    await expectUnavailable(await get("shared"));
    source.end("first");
    expect(await first.text()).toBe("first");
    const [one, two] = await Promise.all([queued, duplicate]);
    expect(await Promise.all([one.text(), two.text()])).toEqual(["shared", "shared"]);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["saturated", "hit", "hit", "hit"]));
  });

  it("coalesces concurrent pre-header GET and HEAD without sharing an aborted client's signal", async () => {
    limits(1, 3);
    const { promise, resolve } = Promise.withResolvers<ReturnType<typeof body>>();
    const send = mockSend().mockReturnValue(promise);
    const get = lookup();
    const controller = new AbortController();
    const cancelled = get("shared", { signal: controller.signal });
    const one = get("shared");
    const two = get("shared");
    const head = get("shared", { method: "HEAD" });
    await expectUnavailable(await get("shared"));
    controller.abort();
    await expectUnavailable(await cancelled);
    resolve(body("shared"));
    const responses = await Promise.all([one, two, head]);
    expect(responses.map((response) => response.headers.get("content-length"))).toEqual([
      "6",
      "6",
      "6",
    ]);
    expect(await Promise.all(responses.map((response) => response.text()))).toEqual([
      "shared",
      "shared",
      "",
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(metrics()).toEqual(["saturated", "aborted", "hit", "hit", "hit"]),
    );
  });

  it("cancels a streaming reader independently, and never joins a partially consumed body", async () => {
    limits(1, 3);
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async () => body("fresh"));
    const get = lookup();
    const controller = new AbortController();
    const [one, two] = await Promise.all([
      get("shared", { signal: controller.signal }),
      get("shared"),
    ]);
    const late = get("shared");
    const cancelled = Promise.allSettled([one.text()]);
    controller.abort();
    expect((await cancelled)[0]?.status).toBe("rejected");
    expect(source.destroyed).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    source.end("original");
    expect(await two.text()).toBe("original");
    expect(await (await late).text()).toBe("fresh");
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["aborted", "hit", "hit"]));
  });

  it("releases a HEAD-only flight without reading the body", async () => {
    limits(1, 1);
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source, ContentLength: 123 })
      .mockImplementation(async () => body("next"));
    const get = lookup();
    const head = await get("first", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("123");
    expect(await head.text()).toBe("");
    expect(source.destroyed).toBe(true);
    expect(await (await get("next")).text()).toBe("next");
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["hit", "hit"]));
  });

  it("does not release an active slot until an abort-ignoring S3 send actually settles", async () => {
    limits(1, 2);
    vi.stubEnv("OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", "30");
    const { promise, resolve } = Promise.withResolvers<{ Body: Readable }>();
    const send = mockSend()
      .mockReturnValueOnce(promise)
      .mockImplementation(async () => body("next"));
    const get = lookup();
    await expectUnavailable(await get("expired"));
    const next = get("next");
    expect(send).toHaveBeenCalledTimes(1);
    const lateBody = new PassThrough();
    resolve({ Body: lateBody });
    expect(await (await next).text()).toBe("next");
    expect(lateBody.destroyed).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["timeout", "hit"]));
  });

  it("shares missing-key errors without changing their cache policy", async () => {
    const send = mockSend().mockRejectedValue(
      new S3ServiceException({
        name: "NoSuchKey",
        $fault: "client",
        $metadata: { httpStatusCode: 404 },
      }),
    );
    const get = lookup();
    const responses = await Promise.all([get("shared"), get("shared")]);
    for (const response of responses) await expectUnavailable(response, 404);
    expect(send).toHaveBeenCalledTimes(1);
    expect(metrics()).toEqual(["miss", "miss"]);
  });

  it("times out header waits and aborts the underlying read", async () => {
    limits(1, 1);
    vi.stubEnv("OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", "25");
    const send = mockSend().mockImplementation(
      async (_command, options: { abortSignal: AbortSignal }) => {
        await delay(500, undefined, { signal: options.abortSignal });
        return body("too late");
      },
    );
    const get = lookup();
    const responses = await Promise.all([get("shared"), get("shared")]);
    for (const response of responses) await expectUnavailable(response);
    expect(send).toHaveBeenCalledTimes(1);
    expect(metrics()).toEqual(["timeout", "timeout"]);
  });

  it("aborts stalled bodies at the read deadline, then frees the slot", async () => {
    limits(1, 2);
    vi.stubEnv("OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", "50");
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async () => body("next"));
    const get = lookup();
    const [one, two] = await Promise.all([get("shared"), get("shared")]);
    const next = get("next");
    const consumed = Promise.allSettled([one.text(), two.text()]);
    expect((await consumed).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(source.destroyed).toBe(true);
    expect(await (await next).text()).toBe("next");
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["timeout", "timeout", "hit"]));
  });
});

describe("archive configuration", () => {
  it("defaults to 16 active reads, 64 waiters, 10s queue and 5s S3", () => {
    expect(readArchiveSettings()).toMatchObject({
      concurrencyLimit: 16,
      queueLimit: 64,
      queueTimeoutMs: 10_000,
      readTimeoutMs: 5_000,
    });
  });

  it.each([
    ["OD_ASSET_ARCHIVE_CONCURRENCY", "0"],
    ["OD_ASSET_ARCHIVE_CONCURRENCY", "257"],
    ["OD_ASSET_ARCHIVE_QUEUE_LIMIT", "-1"],
    ["OD_ASSET_ARCHIVE_QUEUE_TIMEOUT_MS", "1.5"],
    ["OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", ""],
    ["OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", "60001"],
  ])("refuses invalid %s=%s", (name, value) => {
    vi.stubEnv(name, value);
    expect(() => readArchiveSettings()).toThrow(name);
  });
});

it("serves a D8-sized cold module graph through the gateway with at most 16 S3 reads", async () => {
  const shellDir = await mkdtemp(join(tmpdir(), "archive-burst-"));
  try {
    await writeFile(join(shellDir, "index.html"), "<!doctype html><title>Shell</title>");
    let active = 0;
    let peak = 0;
    const send = mockSend().mockImplementation(async (command: GetObjectCommand) => {
      active += 1;
      peak = Math.max(active, peak);
      await delay(40);
      const bytes = Buffer.from(`export default "${command.input.Key}";`);
      const source = Readable.from(
        (async function* () {
          await delay(40);
          yield bytes;
        })(),
      );
      source.once("end", () => {
        active -= 1;
      });
      return { Body: source, ContentLength: bytes.length };
    });
    const app = createGateway({
      registry: { products: [] },
      shellDir,
      assetArchive: readAssetArchive()!,
    });
    const paths = Array.from({ length: 48 }, (_, index) => `/assets/chunk${index}-ABCDEFGH.js`);
    const results = await Promise.all(
      paths.map(async (path) => {
        const response = await app.request(path);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe(IMMUTABLE_ASSET_CACHE);
        expect(response.headers.get("server-timing")).toBe('odAssetArchive;desc="hit"');
        expect(response.headers.get("content-type")).toContain("javascript");
        return response.text();
      }),
    );
    expect(results).toEqual(paths.map((path) => `export default "${path.slice(1)}";`));
    expect(peak).toBe(16);
    expect(send).toHaveBeenCalledTimes(48);
    await vi.waitFor(() => expect(metrics()).toEqual(Array(48).fill("hit")));
  } finally {
    await rm(shellDir, { recursive: true, force: true });
  }
});
