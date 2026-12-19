import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { TEST_APP_ARCHIVE_PREFIX } from "../../../registry/motion-delivery.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { type GetObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { production } from "../../../registry/production-release.ts";
import { configureProduction } from "../../../scripts/lib/production-site-fixture.ts";
import { IMMUTABLE_ASSET_CACHE } from "../../../registry/shell-assets.ts";
import { createGateway } from "./app.ts";
import type { ArchiveObservation } from "./archive-scheduler.ts";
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

function observations() {
  return vi
    .mocked(console.log)
    .mock.calls.map(
      ([message]) =>
        JSON.parse(message) as ArchiveObservation & { metric: string; outcome: string },
    );
}

function metrics() {
  return observations().map(({ outcome }) => outcome);
}

function counts() {
  const rows = observations();
  return {
    enqueued: rows.filter((row) => row.enqueued).length,
    flights: rows.filter((row) => row.flight_started).length,
    coalesced: rows.filter((row) => row.coalesced).length,
    active: Math.max(...rows.map((row) => row.active)),
    queueDepth: Math.max(...rows.map((row) => row.queue_depth)),
  };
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

it("keeps production shell assets and signed app releases on separate S3 clients", async () => {
  configureProduction();
  expect(() => readAssetArchive("app-releases/test/")).toThrow("explicit production delivery");
  const archive = readAssetArchive(production.prefix)!;
  const send = mockSend().mockImplementation(async () => body("ok"));
  const read = (path: string) => archive(new Request("https://gateway.test" + path), path);
  const version = "a".repeat(64);
  const shell = "assets/app-ABCDEFGH.js";
  const game = "app-releases/prod/game/" + version + "/release.json";
  const motion = "app-releases/prod/motion/" + version + "/files/App.js";
  for (const key of [shell, game, motion]) expect(await (await read("/" + key)).text()).toBe("ok");
  expect(send.mock.calls.map(([command]) => command.input)).toEqual([
    { Bucket: "refly-prod-od-gateway-assets-186593931982", Key: shell },
    ...[game, motion].map((Key) => ({
      Bucket: "refly-prod-od-app-releases-186593931982",
      Key,
      ExpectedBucketOwner: production.account,
      ChecksumMode: "ENABLED",
    })),
  ]);
  expect(send.mock.contexts[0]).not.toBe(send.mock.contexts[1]);
  expect(send.mock.contexts[1]).toBe(send.mock.contexts[2]);
  send.mockRejectedValueOnce(new Error("archive unavailable"));
  await expectUnavailable(await read("/" + motion), 503);
  await expectUnavailable(await read("/" + game.replace("/prod/", "/test/")), 404);
  await expectUnavailable(await read("/" + game.replace("/game/", "/other/")), 404);
  expect(send).toHaveBeenCalledTimes(4);
});

it("rejects production app reads when delivery is disabled", () => {
  vi.stubEnv("OD_PROD_APP_DELIVERY", "0");
  expect(() => readAssetArchive(production.prefix)).toThrow("explicit production delivery");
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("AWS_ROLE_ARN", production.archiveReader);
  expect(readArchiveSettings).toThrow("production app archive");
});

it("rejects non-public archive keys without contacting S3", async () => {
  const send = mockSend();
  const path = "/assets/bundle-12345678.js.map";
  const archive = readAssetArchive()!;
  await expectUnavailable(await archive(new Request(`https://gateway.test${path}`), path), 404);
  expect(send).not.toHaveBeenCalled();
});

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
  expect(observations()).toEqual([
    {
      metric: "od.gateway.asset_archive",
      outcome,
      enqueued: false,
      wait_ms: 0,
      active: 1,
      queue_depth: 0,
      flight_started: true,
      coalesced: false,
    },
  ]);
});

it.each([
  ["js", "text/javascript; charset=utf-8", null],
  ["css", "text/css; charset=utf-8", null],
  ["m4a", "audio/mp4", null],
  ["png", "image/png", null],
  ["svg", "image/svg+xml; charset=utf-8", "sandbox; default-src 'none'"],
] as const)(
  "serves %s with matching headers from every asset source",
  async (extension, mime, csp) => {
    const root = await mkdtemp(join(tmpdir(), "archive-headers-"));
    try {
      const shellDir = join(root, "shell");
      const motionStore = join(root, "motion");
      const version = "a".repeat(64);
      const files = join(motionStore, "releases", version, "files");
      const local = `local-ABCDEFGH.${extension}`;
      const archived = `archived-ABCDEFGH.${extension}`;
      await mkdir(join(shellDir, "assets"), { recursive: true });
      await mkdir(files, { recursive: true });
      const payload = "asset fixture";
      await writeFile(join(shellDir, "assets", local), payload);
      await writeFile(join(files, local), payload);
      const send = mockSend().mockImplementation(async () => body(payload));
      const app = createGateway({
        registry: { products: [] },
        shellDir,
        motionStore,
        assetArchive: readAssetArchive()!,
      });
      for (const method of ["GET", "HEAD"]) {
        for (const path of [
          `/assets/${local}`,
          `/assets/${archived}`,
          `/__od/motion/${version}/${local}`,
        ]) {
          const response = await app.request(path, { method });
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe(mime);
          expect(response.headers.get("cache-control")).toBe(IMMUTABLE_ASSET_CACHE);
          expect(response.headers.get("x-content-type-options")).toBe("nosniff");
          expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
          expect(response.headers.get("content-security-policy")).toBe(csp);
          expect(response.headers.get("content-length")).toBe(String(payload.length));
          expect(await response.text()).toBe(method === "GET" ? payload : "");
        }
      }
      expect(send.mock.calls.map(([command]) => command.input.Key)).toEqual([
        `assets/${archived}`,
        `assets/${archived}`,
      ]);
      await vi.waitFor(() => expect(metrics()).toEqual(["hit", "hit"]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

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
    expect(counts()).toEqual({ enqueued: 0, flights: 2, coalesced: 0, active: 2, queueDepth: 0 });
    expect(observations().every((row) => row.wait_ms === 0)).toBe(true);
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
    expect(counts()).toEqual({ enqueued: 2, flights: 3, coalesced: 0, active: 1, queueDepth: 2 });
    expect(observations()[0]).toMatchObject({
      outcome: "saturated",
      enqueued: false,
      wait_ms: 0,
      active: 1,
      queue_depth: 2,
      flight_started: false,
      coalesced: false,
    });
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
    expect(observations()[0]).toMatchObject({
      enqueued: true,
      active: 1,
      queue_depth: 1,
      flight_started: false,
      coalesced: false,
    });
    expect(observations()[0]!.wait_ms).toBeGreaterThan(0);
    expect(counts()).toEqual({ enqueued: 2, flights: 2, coalesced: 0, active: 1, queueDepth: 1 });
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
    expect(observations()[0]).toMatchObject({
      enqueued: true,
      active: 1,
      queue_depth: 1,
      flight_started: false,
      coalesced: false,
    });
    expect(observations()[0]!.wait_ms).toBeGreaterThanOrEqual(0);
    expect(counts()).toEqual({ enqueued: 2, flights: 2, coalesced: 0, active: 1, queueDepth: 1 });
  });

  it("coalesces same-key queued requests and measures each reader's own wait", async () => {
    limits(1, 2);
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const source = new PassThrough();
    const shared = Promise.withResolvers<ReturnType<typeof body>>();
    const send = mockSend().mockResolvedValueOnce({ Body: source }).mockReturnValue(shared.promise);
    const get = lookup();
    const first = await get("first");
    now = 110;
    const queued = get("shared");
    now = 120;
    const duplicate = get("shared");
    await expectUnavailable(await get("shared"));
    now = 150;
    source.end("first");
    expect(await first.text()).toBe("first");
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    now = 500;
    shared.resolve(body("shared"));
    const [one, two] = await Promise.all([queued, duplicate]);
    expect(await Promise.all([one.text(), two.text()])).toEqual(["shared", "shared"]);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["saturated", "hit", "hit", "hit"]));
    expect(counts()).toEqual({ enqueued: 2, flights: 2, coalesced: 1, active: 1, queueDepth: 2 });
    expect(observations().filter((row) => row.enqueued)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          wait_ms: 40,
          queue_depth: 1,
          flight_started: true,
          coalesced: false,
        }),
        expect.objectContaining({
          wait_ms: 30,
          queue_depth: 2,
          flight_started: false,
          coalesced: true,
        }),
      ]),
    );
  });

  it("attributes a queued flight to a surviving reader when its first reader aborts", async () => {
    limits(1, 2);
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const source = new PassThrough();
    const send = mockSend()
      .mockResolvedValueOnce({ Body: source })
      .mockImplementation(async () => body("shared"));
    const get = lookup();
    const first = await get("first");
    const controller = new AbortController();
    now = 110;
    const cancelled = get("shared", { signal: controller.signal });
    now = 120;
    const survivor = get("shared");
    now = 130;
    controller.abort();
    await expectUnavailable(await cancelled);
    now = 150;
    source.end("first");
    expect(await first.text()).toBe("first");
    expect(await (await survivor).text()).toBe("shared");
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(metrics()).toEqual(["aborted", "hit", "hit"]));
    expect(counts()).toEqual({ enqueued: 2, flights: 2, coalesced: 0, active: 1, queueDepth: 2 });
    expect(observations().filter((row) => row.enqueued)).toEqual([
      expect.objectContaining({
        outcome: "aborted",
        wait_ms: 20,
        flight_started: false,
        coalesced: false,
      }),
      expect.objectContaining({
        outcome: "hit",
        wait_ms: 30,
        flight_started: true,
        coalesced: false,
      }),
    ]);
  });

  it("does not count a flight that expires with all its queued readers", async () => {
    limits(1, 2);
    vi.stubEnv("OD_ASSET_ARCHIVE_QUEUE_TIMEOUT_MS", "25");
    const source = new PassThrough();
    const send = mockSend().mockResolvedValueOnce({ Body: source });
    const get = lookup();
    const first = await get("first");
    const responses = await Promise.all([get("shared"), get("shared")]);
    for (const response of responses) await expectUnavailable(response);
    expect(send).toHaveBeenCalledTimes(1);
    source.end("first");
    expect(await first.text()).toBe("first");
    await vi.waitFor(() => expect(metrics()).toEqual(["queue_timeout", "queue_timeout", "hit"]));
    expect(counts()).toEqual({ enqueued: 2, flights: 1, coalesced: 0, active: 1, queueDepth: 2 });
    expect(
      observations()
        .filter((row) => row.enqueued)
        .every((row) => row.wait_ms > 0),
    ).toBe(true);
  });

  it("records an already-aborted request without admitting it", async () => {
    const send = mockSend();
    const controller = new AbortController();
    controller.abort();
    await expectUnavailable(await lookup()("cancelled", { signal: controller.signal }));
    expect(send).not.toHaveBeenCalled();
    expect(observations()).toEqual([
      {
        metric: "od.gateway.asset_archive",
        outcome: "aborted",
        enqueued: false,
        wait_ms: 0,
        active: 0,
        queue_depth: 0,
        flight_started: false,
        coalesced: false,
      },
    ]);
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
    expect(counts()).toEqual({ enqueued: 0, flights: 1, coalesced: 3, active: 1, queueDepth: 0 });
    expect(observations()[1]).toMatchObject({ outcome: "aborted", flight_started: true });
    expect(observations().every((row) => row.wait_ms === 0)).toBe(true);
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
    expect(counts()).toEqual({ enqueued: 1, flights: 2, coalesced: 1, active: 1, queueDepth: 1 });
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
    expect(counts()).toEqual({ enqueued: 0, flights: 1, coalesced: 1, active: 1, queueDepth: 0 });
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
    expect(counts()).toEqual({ enqueued: 0, flights: 1, coalesced: 1, active: 1, queueDepth: 0 });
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
    expect(counts()).toEqual({ enqueued: 1, flights: 2, coalesced: 1, active: 1, queueDepth: 1 });
  });

  it("reports one terminal observation per reader of an errored shared body", async () => {
    const source = new PassThrough();
    const send = mockSend().mockResolvedValueOnce({ Body: source });
    const get = lookup();
    const [one, two] = await Promise.all([get("shared"), get("shared")]);
    const consumed = Promise.allSettled([one.text(), two.text()]);
    source.destroy(new Error("fixture stream failure"));
    expect((await consumed).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(metrics()).toEqual(["stream_error", "stream_error"]));
    expect(counts()).toEqual({ enqueued: 0, flights: 1, coalesced: 1, active: 1, queueDepth: 0 });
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
    await mkdir(join(shellDir, "assets"));
    await writeFile(join(shellDir, "assets/local-ABCDEFGH.js"), "local");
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
    expect(await (await app.request("/assets/local-ABCDEFGH.js")).text()).toBe("local");
    expect(observations()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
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
    expect(counts()).toEqual({
      enqueued: 32,
      flights: 48,
      coalesced: 0,
      active: 16,
      queueDepth: 32,
    });
    expect(
      observations()
        .filter((row) => row.enqueued)
        .every((row) => row.wait_ms > 0),
    ).toBe(true);
    expect(
      observations()
        .filter((row) => !row.enqueued)
        .every((row) => row.wait_ms === 0),
    ).toBe(true);
  } finally {
    await rm(shellDir, { recursive: true, force: true });
  }
});

it("maps normalized shell misses only to the shared S3 assets prefix, never to product objects", async () => {
  const root = await mkdtemp(join(tmpdir(), "shell-origin-"));
  const requests: string[] = [];
  await using endpoint = createServer((request, response) => {
    request.resume();
    requests.push(request.method + " " + request.url?.split("?")[0]);
    if (request.method === "POST") {
      response.setHeader("Content-Type", "text/xml");
      response.end(`<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
        <AssumeRoleWithWebIdentityResult><Credentials>
        <AccessKeyId>fixture</AccessKeyId><SecretAccessKey>fixture</SecretAccessKey>
        <SessionToken>fixture</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration>
        </Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`);
    } else response.end("shared shell bytes");
  });
  try {
    endpoint.listen(0, "127.0.0.1");
    await once(endpoint, "listening");
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const url = "http://127.0.0.1:" + address.port;
    for (const key of ["AWS_ENDPOINT_URL", "AWS_ENDPOINT_URL_STS", "AWS_ENDPOINT_URL_S3"])
      vi.stubEnv(key, url);
    vi.stubEnv("AWS_IGNORE_CONFIGURED_ENDPOINT_URLS", "false");
    const token = join(root, "identity");
    await writeFile(token, "fixture");
    vi.stubEnv("AWS_WEB_IDENTITY_TOKEN_FILE", token);
    const shellDir = join(root, "shell");
    await mkdir(join(shellDir, "assets"), { recursive: true });
    await writeFile(join(shellDir, "assets/local-12345678.js"), "local");
    const assetArchive = readAssetArchive(TEST_APP_ARCHIVE_PREFIX)!;
    const app = createGateway({
      registry: { products: [{ name: "motion", serviceUrl: "http://motion.example" }] },
      shellDir,
      assetArchive,
    });
    expect(await (await app.request("/assets/local-12345678.js")).text()).toBe("local");
    expect(requests).toEqual([]);
    const response = await app.request("/assets/./prior-12345678.js?cache=1");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("shared shell bytes");
    for (const product of ["design", "motion", "game"]) {
      const object =
        TEST_APP_ARCHIVE_PREFIX + product + "/" + "a".repeat(64) + "/files/prior-12345678.js";
      for (const path of [
        "/" + object,
        "/assets/../" + object,
        "/assets/%2e%2e/" + object,
        "/assets/..%2F" + object.replaceAll("/", "%2F"),
        "/assets//" + object,
      ])
        expect((await app.request(path)).status).toBe(404);
    }
    expect(requests).toEqual(["POST /", "GET /fixture-bucket/assets/prior-12345678.js"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
