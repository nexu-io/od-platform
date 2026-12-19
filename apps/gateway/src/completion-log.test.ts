import { Console } from "node:console";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";
import { createCompletionLog } from "./completion-log.ts";
import { GameForwardObservation } from "./game-forward-observation.ts";
import { beginSiteRequest, completionLog } from "./request-observation.ts";
import { observationEnv } from "./env.ts";
import { GatewayMetrics } from "./gateway-metrics.ts";
import { rawSiteError } from "./site-response.ts";

vi.hoisted(() => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_HTTP_OBSERVATION", undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function line(id: number) {
  const data = JSON.stringify({ event: "game_forward", request_id: id, note: "é" });
  return data + " ".repeat(1023 - Buffer.byteLength(data));
}

it("bounds a stalled pipe and resumes exactly once per line with observation enabled", async () => {
  const output = new PassThrough({ highWaterMark: 1 });
  const log = createCompletionLog(output);
  log.write(line(0), false);
  for (let i = 1; i <= 24000; i++) log.write(line(i), false);
  for (let i = 1; i <= 80; i++) log.write(line(i), true);
  expect(output.listenerCount("drain")).toBe(1);
  expect(output.writableLength).toBe(1024);
  expect(log.stats()).toEqual({ queuedBytes: 65 * 1024, regular: 24000, priority: 16 });
  const body = text(output);
  await vi.waitFor(() => expect(output.listenerCount("drain")).toBe(0));
  expect(log.stats().queuedBytes).toBe(0);
  log.write(line(81), false);
  log.write(line(82), false);
  await vi.waitFor(() => expect(output.listenerCount("drain")).toBe(0));
  output.end();
  const events = (await body)
    .trim()
    .split("\n")
    .map((entry) => JSON.parse(entry));
  const ids = events
    .filter((event) => event.event === "game_forward")
    .map((event) => event.request_id);
  expect(ids).toEqual([...Array.from({ length: 65 }, (_, i) => i), 81]);
  const summaries = events.filter((event) => event.event === "completion_logs_dropped");
  expect(summaries).toMatchObject([
    { regular: 24000, priority: 16 },
    { regular: 1, priority: 0 },
  ]);
  expect(log.stats()).toEqual({ queuedBytes: 0, regular: 24001, priority: 16 });
});

it("renders the queue gauge and cumulative drops with fixed labels", () => {
  vi.spyOn(completionLog, "stats").mockReturnValue({ queuedBytes: 2048, regular: 17, priority: 3 });
  const metrics = new GatewayMetrics().render();
  expect(metrics).toContain('od_http_completion_log_queue_bytes{service="od-gateway"} 2048');
  expect(metrics).toContain(
    'od_http_completion_log_dropped_total{service="od-gateway",priority="regular"} 17',
  );
  expect(metrics).toContain(
    'od_http_completion_log_dropped_total{service="od-gateway",priority="priority"} 3',
  );
});

it("keeps the original production logs when observation is off, including retries and early errors", async () => {
  expect(observationEnv).toBeUndefined();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const flags = { forward: true, motion: false, game: false };
  let attempts = 0;
  using site = await productionFixture(flags, undefined, (req, res) => {
    if (req.url === "/retry" && ++attempts === 1) req.socket.destroy();
    else res.end("ok");
  });
  const headers = {
    "cf-ray": "0123456789abcdef-SJC",
    "x-amzn-trace-id": "Root=1-67891233-abcdef012345678912345678",
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
  };
  const first = await site.read("/", headers);
  const retry = await site.read("/retry", headers);
  site.drain();
  const drain = await site.read("/", headers);
  expect(rawSiteError(431)).toContain("X-OD-Request-Id:");
  expect(drain.status).toBe(503);
  for (const response of [first, retry, drain])
    expect(response.headers["x-od-request-id"]).toBeTruthy();
  const original = {
    event: "game_forward",
    backend: "game",
    upstream_status: 200,
    duration_ms: expect.any(Number),
    request_started_at: expect.any(String),
    timestamp: expect.any(String),
    termination_reason: null,
    upstream_socket: "new",
    upstream_phase: "headers_received",
    upstream_header_wait_ms: expect.any(Number),
  };
  expect(log.mock.calls.map(([entry]) => JSON.parse(String(entry)))).toEqual([original, original]);
  expect(warn.mock.calls.map(([entry]) => JSON.parse(String(entry)))).toEqual([
    {
      event: "game_document_interrupted",
      reason: "reset",
      retrying: true,
      termination_reason: "upstream_error",
      upstream_socket: "reused",
      upstream_phase: "waiting_headers",
      upstream_header_wait_ms: expect.any(Number),
    },
  ]);
});

it("preserves every original game_forward line across a stalled pipe with observation off", async () => {
  expect(observationEnv).toBeUndefined();
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  const pipe = new PassThrough({ highWaterMark: 1 });
  vi.stubGlobal("console", new Console(pipe));
  const reply = new IncomingMessage(new Socket());
  reply.statusCode = 200;
  const expected: string[] = [];
  for (let i = 0; i < 1024; i++) {
    const log = beginSiteRequest();
    const observation = new GameForwardObservation();
    const start = new Date().toISOString();
    vi.advanceTimersByTime(1);
    const succeeded = i % 2 === 0;
    if (succeeded) observation.headers();
    else observation.fail("upstream_error");
    log.record(succeeded ? 200 : 502, succeeded ? reply : null, observation);
    expected.push(
      JSON.stringify({
        event: "game_forward",
        backend: "game",
        upstream_status: succeeded ? 200 : null,
        duration_ms: 1,
        request_started_at: start,
        timestamp: new Date().toISOString(),
        termination_reason: succeeded ? null : "upstream_connect_error",
        upstream_socket: "unassigned",
        upstream_phase: succeeded ? "headers_received" : "connecting",
        upstream_header_wait_ms: null,
      }),
    );
  }
  expect(pipe.writableNeedDrain).toBe(true);
  expect(pipe.writableLength).toBeGreaterThan(64 * 1024);
  const recovered = text(pipe);
  pipe.end();
  expect(await recovered).toBe(expected.join("\n") + "\n");
});
