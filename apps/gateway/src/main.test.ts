import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  Agent,
  createServer as createHttpServer,
  get,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readHttpTimeouts,
  readShutdownSettings,
  readShellHeaders,
  readVisitorConsentSettings,
} from "./env.ts";

const main = fileURLToPath(new URL("main.ts", import.meta.url));

interface Run {
  /** Exit code; null when the gateway started listening and the test stopped it. */
  code: number | null;
  stdout: string;
  stderr: string;
}

async function startGateway(env: NodeJS.ProcessEnv): Promise<Run> {
  const child = spawn(process.execPath, [main], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    if (stdout.includes("listening")) child.kill();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const timer = setTimeout(() => child.kill(), 5_000);
  const [code] = (await once(child, "exit")) as [number | null];
  clearTimeout(timer);
  return { code, stdout, stderr };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (typeof address !== "object" || address === null) throw new Error("no port");
  return address.port;
}

it("rejects an invalid Motion editor preload budget with one line before listening", async () => {
  const run = await startGateway({ OD_MOTION_EDITOR_PRELOAD: "invalid" });
  expect(run.code).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toBe("od-platform gateway: OD_MOTION_EDITOR_PRELOAD must be mount or core\n");
});

describe("gateway startup: PORT", () => {
  it.each(["", "abc", "0", "65536", "80.5", "8080 ", "0x50", "-1", "08080"])(
    "refuses PORT=%j with one line and exit code 1, without listening",
    async (value) => {
      const run = await startGateway({ PORT: value });
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(
        `od-platform gateway: PORT must be an integer from 1 to 65535, got ${JSON.stringify(value)}\n`,
      );
      expect(run.code).toBe(1);
    },
  );

  it("listens on a valid PORT", async () => {
    const port = await freePort();
    const run = await startGateway({ PORT: String(port) });
    expect(run.stdout).toBe(`od-platform gateway listening on http://localhost:${port}\n`);
    expect(run.stderr).toBe("");
  });
});

it.each(["0", "100.5", "2147483648"])(
  "rejects an invalid shutdown timeout %s before listening",
  async (timeout) => {
    const run = await startGateway({
      PORT: String(await freePort()),
      OD_SHUTDOWN_TIMEOUT_MS: timeout,
    });
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("OD_SHUTDOWN_TIMEOUT_MS must be an integer");
  },
);

describe("gateway HTTP timeouts", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps the ALB idle deadline first and leaves uploads without a total time limit", () => {
    vi.stubEnv("OD_HTTP_KEEP_ALIVE_TIMEOUT_MS", undefined);
    vi.stubEnv("OD_HTTP_HEADERS_TIMEOUT_MS", undefined);
    vi.stubEnv("OD_HTTP_REQUEST_TIMEOUT_MS", undefined);
    expect(readHttpTimeouts()).toEqual({
      keepAliveTimeout: 3_660_000,
      headersTimeout: 3_670_000,
      requestTimeout: 0,
    });
    vi.stubEnv("OD_HTTP_KEEP_ALIVE_TIMEOUT_MS", "3700000");
    expect(readHttpTimeouts().headersTimeout).toBe(3_710_000);
    vi.stubEnv("OD_HTTP_HEADERS_TIMEOUT_MS", "3720000");
    vi.stubEnv("OD_HTTP_REQUEST_TIMEOUT_MS", "4000000");
    expect(readHttpTimeouts()).toEqual({
      keepAliveTimeout: 3_700_000,
      headersTimeout: 3_720_000,
      requestTimeout: 4_000_000,
    });
  });

  it.each([
    ["OD_HTTP_KEEP_ALIVE_TIMEOUT_MS", "3600000"],
    ["OD_HTTP_KEEP_ALIVE_TIMEOUT_MS", "2147483647"],
    ["OD_HTTP_HEADERS_TIMEOUT_MS", "3660000"],
    ["OD_HTTP_REQUEST_TIMEOUT_MS", "3669999"],
    ["OD_HTTP_REQUEST_TIMEOUT_MS", "-1"],
  ])("rejects unsafe %s=%s before listening", async (name, value) => {
    const run = await startGateway({ [name]: value });
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(name);
  });
});

describe("gateway shutdown budget", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("preserves immediate close and existing deadlines without a delay", () => {
    vi.stubEnv("OD_SHUTDOWN_DELAY_MS", undefined);
    vi.stubEnv("OD_SHUTDOWN_TIMEOUT_MS", undefined);
    expect(readShutdownSettings()).toEqual({ delay: 0, timeout: 25_000 });
    expect(readShutdownSettings(true)).toEqual({ delay: 10_000, timeout: 60_000 });
    vi.stubEnv("OD_SHUTDOWN_DELAY_MS", "0");
    vi.stubEnv("OD_SHUTDOWN_TIMEOUT_MS", "90000");
    expect(readShutdownSettings()).toEqual({ delay: 0, timeout: 90_000 });
    expect(readShutdownSettings(true)).toEqual({ delay: 0, timeout: 90_000 });
  });
  it("keeps the other original default for each single full-site shutdown override", () => {
    vi.stubEnv("OD_SHUTDOWN_DELAY_MS", "5000");
    vi.stubEnv("OD_SHUTDOWN_TIMEOUT_MS", undefined);
    expect(readShutdownSettings(true)).toEqual({ delay: 5_000, timeout: 25_000 });
    vi.stubEnv("OD_SHUTDOWN_DELAY_MS", undefined);
    vi.stubEnv("OD_SHUTDOWN_TIMEOUT_MS", "45000");
    expect(readShutdownSettings(true)).toEqual({ delay: 0, timeout: 45_000 });
  });
  it.each(["", "-1", "10.5", " 1000", "1e4", "00", "100000"])("rejects delay %j", (value) => {
    vi.stubEnv("OD_SHUTDOWN_DELAY_MS", value);
    expect(readShutdownSettings).toThrow("OD_SHUTDOWN_DELAY_MS");
  });
  it("reserves time for preStop and exit and rejects excess before listening", async () => {
    vi.stubEnv("OD_SHUTDOWN_DELAY_MS", "25000");
    vi.stubEnv("OD_SHUTDOWN_TIMEOUT_MS", "60000");
    expect(readShutdownSettings()).toEqual({ delay: 25_000, timeout: 60_000 });
    const run = await startGateway({
      OD_SHUTDOWN_DELAY_MS: "25001",
      OD_SHUTDOWN_TIMEOUT_MS: "60000",
    });
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("must not exceed 85000");
  });
});

describe("gateway startup: shell headers", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("normalizes HTTPS origins and enables origin-keyed agent clustering for 1", () => {
    vi.stubEnv(
      "OD_PRECONNECT_ORIGINS",
      " HTTPS://Assets.Example:443/, https://preview.example:8443 ",
    );
    vi.stubEnv("OD_ORIGIN_AGENT_CLUSTER", "1");

    expect(readShellHeaders()).toMatchObject({
      preconnectOrigins: ["https://assets.example", "https://preview.example:8443"],
      originAgentCluster: true,
    });
  });

  it.each([
    [undefined, undefined],
    ["  ", "true"],
  ])(
    "disables the headers with OD_PRECONNECT_ORIGINS=%j and OD_ORIGIN_AGENT_CLUSTER=%j",
    (origins, cluster) => {
      vi.stubEnv("OD_PRECONNECT_ORIGINS", origins);
      vi.stubEnv("OD_ORIGIN_AGENT_CLUSTER", cluster);

      expect(readShellHeaders()).toMatchObject({
        preconnectOrigins: [],
        originAgentCluster: false,
      });
    },
  );

  it("serves customized document headers from the running gateway", async () => {
    const port = await freePort();
    const dir = await mkdtemp(join(tmpdir(), "od-document-headers-"));
    const page = "<!doctype html><title>Shell</title>";
    await writeFile(join(dir, "index.html"), page);
    const child = spawn(process.execPath, [main], {
      env: {
        PORT: String(port),
        OD_SHELL_DIR: dir,
        OD_CSP_REPORT_ONLY: " default-src 'self' ",
        OD_PERMISSIONS_POLICY: "",
        OD_CROSS_ORIGIN_OPENER_POLICY: "same-origin",
        OD_REFERRER_POLICY: "  ",
        OD_ORIGIN_AGENT_CLUSTER: "1",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = once(child, "exit");
    try {
      await once(child.stdout, "data", { signal: AbortSignal.timeout(3_000) });
      const request = get(`http://127.0.0.1:${port}/index.html`, {
        signal: AbortSignal.timeout(1_000),
      });
      const [response] = (await once(request, "response")) as [IncomingMessage];
      expect(response.statusCode).toBe(200);
      expect(await text(response)).toBe(page);
      expect(response.headers["content-security-policy-report-only"]).toBe("default-src 'self'");
      expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
      expect(response.headers["permissions-policy"]).toBeUndefined();
      expect(response.headers["referrer-policy"]).toBeUndefined();
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["origin-agent-cluster"]).toBe("?1");
    } finally {
      child.kill("SIGKILL");
      await exited;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    "no-referrer\r\nSet-Cookie: a=b",
    "no-referrer\n",
    "\t",
    "\u00a0no-referrer",
    "same\u00e9origin",
  ])("rejects the document header value %j before listening", async (value) => {
    const run = await startGateway({ OD_REFERRER_POLICY: value });
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      "od-platform gateway: OD_REFERRER_POLICY must be printable ASCII on one line\n",
    );
  });

  it.each([
    "http://example.com",
    "https://example.com:65536",
    "https://example.com/assets",
    "https://example.com/other/..",
    "https://example.com?",
    "https://example.com#section",
    "https://user@example.com",
    "https:example.com",
    "",
  ])("rejects a list containing %j before listening", async (origin) => {
    const run = await startGateway({ OD_PRECONNECT_ORIGINS: `https://valid.example,${origin}` });
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      "od-platform gateway: OD_PRECONNECT_ORIGINS entry 2 must be an HTTPS origin\n",
    );
  });
});

interface DrainGateway {
  port: number;
  child: ChildProcess;
  exited: Promise<unknown[]>;
  requestStarted: Promise<ServerResponse>;
}

async function withDrainGateway(
  run: (gateway: DrainGateway) => Promise<void>,
  settings: NodeJS.ProcessEnv = {},
) {
  const requestStarted = Promise.withResolvers<ServerResponse>();
  const upstream = createHttpServer((request, response) => {
    if (request.url === "/api/motion/new") response.end("served while unready");
    else if (request.url === "/api/motion/stream") response.write("partial");
    else requestStarted.resolve(response);
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const port = await freePort();
  const tmp = await mkdtemp(join(tmpdir(), "od-keep-alive-"));
  const path = join(tmp, "products.json");
  const serviceUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await writeFile(path, JSON.stringify({ products: [{ name: "motion", serviceUrl }] }));

  const child = spawn(process.execPath, [main], {
    env: {
      PORT: String(port),
      OD_REGISTRY_PATH: path,
      OD_SHUTDOWN_TIMEOUT_MS: "5000",
      ...settings,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  try {
    await once(child.stdout, "data", { signal: AbortSignal.timeout(3_000) });
    await run({ port, child, exited, requestStarted: requestStarted.promise });
  } finally {
    child.kill("SIGKILL");
    await exited;
    upstream.close();
    upstream.closeAllConnections();
    await rm(tmp, { recursive: true, force: true });
  }
}

it("keeps the same ALB connection past the Node idle boundary and releases it on drain", async () => {
  await withDrainGateway(async ({ port, child, exited }) => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      async function probe() {
        const request = get(`http://127.0.0.1:${port}/healthz`, { agent });
        const [response] = (await once(request, "response")) as [IncomingMessage];
        expect(response.statusCode).toBe(200);
        await text(response);
        return request;
      }
      const first = await probe();
      await delay(6_300);
      const second = await probe();
      expect(second.reusedSocket).toBe(true);
      expect(second.socket).toBe(first.socket);
      child.kill("SIGTERM");
      await expect(exited).resolves.toEqual([0, null]);
    } finally {
      agent.destroy();
    }
  });
}, 12_000);

it("serves new work while unready, then drains existing requests and forces overdue streams closed", async () => {
  const delayMs = 600;
  const timeout = 600;
  await withDrainGateway(
    async ({ port, child, exited, requestStarted }) => {
      const origin = "http://127.0.0.1:" + port;
      async function receive(path: string) {
        const req = get(origin + path, { agent: false });
        const [response] = (await once(req, "response")) as [IncomingMessage];
        return response;
      }
      const pending = receive("/api/motion/projects");
      const upstream = await requestStarted;
      const probe = async () => {
        const response = await receive("/readyz");
        await text(response);
        return response.statusCode;
      };
      expect(await probe()).toBe(200);
      const started = performance.now();
      child.kill("SIGTERM");
      await vi.waitFor(async () => expect(await probe()).toBe(503), { timeout: 400 });
      const health = await receive("/healthz");
      expect(health.statusCode).toBe(200);
      await text(health);
      const fresh = await receive("/api/motion/new");
      expect(fresh.statusCode).toBe(200);
      expect(await text(fresh)).toBe("served while unready");
      const stream = await receive("/api/motion/stream");
      expect(stream.statusCode).toBe(200);
      const interrupted = text(stream).catch((error: unknown) => error);
      await delay(200);
      child.kill("SIGTERM");
      await vi.waitFor(
        async () => {
          await expect(probe()).rejects.toMatchObject({ code: "ECONNREFUSED" });
        },
        { timeout: delayMs + 300 },
      );
      expect(performance.now() - started).toBeGreaterThanOrEqual(delayMs - 50);
      upstream.end("finished during drain");
      expect(await text(await pending)).toBe("finished during drain");
      expect(await interrupted).toMatchObject({ code: "ECONNRESET" });
      expect(stream.complete).toBe(false);
      await expect(exited).resolves.toEqual([0, null]);
      const elapsed = performance.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(delayMs + timeout - 50);
      expect(elapsed).toBeLessThan(delayMs + timeout + 1_000);
    },
    { OD_SHUTDOWN_DELAY_MS: String(delayMs), OD_SHUTDOWN_TIMEOUT_MS: String(timeout) },
  );
}, 10_000);

it("closes a keep-alive connection as soon as its in-flight response completes on SIGTERM", async () => {
  await withDrainGateway(async ({ port, child, exited, requestStarted }) => {
    const agent = new Agent({ keepAlive: true });
    try {
      const request = get(`http://127.0.0.1:${port}/api/motion/projects`, { agent });
      const received = once(request, "response") as Promise<[IncomingMessage]>;
      const pending = await requestStarted;

      const started = performance.now();
      child.kill("SIGTERM");
      await delay(100);
      child.kill("SIGTERM");
      pending.end("completed with keep-alive");

      const [response] = await received;
      expect(response.statusCode).toBe(200);
      expect(await text(response)).toBe("completed with keep-alive");
      await expect(exited).resolves.toEqual([0, null]);
      expect(performance.now() - started).toBeLessThan(1_500);
    } finally {
      agent.destroy();
    }
  });
}, 10_000);

it("finishes all pipelined responses on a draining connection before closing it", async () => {
  await withDrainGateway(async ({ port, child, exited, requestStarted }) => {
    const socket = connect(port, "127.0.0.1");
    try {
      const replies = text(socket);
      socket.write("GET /api/motion/projects HTTP/1.1\r\nHost: localhost\r\n\r\n");
      const pending = await requestStarted;

      child.kill("SIGTERM");
      await delay(100);
      socket.write(
        "GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n" +
          "GET /readyz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
      );
      await delay(100);
      pending.end("first response");

      expect(await replies).toMatch(
        /HTTP\/1\.1 200 OK[\s\S]*first response[\s\S]*HTTP\/1\.1 200 OK[\s\S]*\{"ok":true\}HTTP\/1\.1 503[\s\S]*\{"ok":false\}/,
      );
      await expect(exited).resolves.toEqual([0, null]);
    } finally {
      socket.destroy();
    }
  });
}, 10_000);

it.each([
  ["prod", undefined, false],
  ["prod", "1", true],
  ["test", undefined, true],
] as const)("drains on SIGTERM (%s, %s)", async (deployment, enabled, observing) => {
  const requestStarted = Promise.withResolvers<ServerResponse>();
  const streamClosed = Promise.withResolvers<void>();
  const upstream = createHttpServer((request, response) => {
    if (request.url === "/mcp") {
      response.once("close", streamClosed.resolve);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: started\n\n");
    } else {
      requestStarted.resolve(response);
    }
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const port = await freePort();
  const metricsPort = await freePort();
  const tmp = await mkdtemp(join(tmpdir(), "od-shutdown-"));
  const path = join(tmp, "products.json");
  const serviceUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await writeFile(path, JSON.stringify({ products: [{ name: "motion", serviceUrl }] }));

  const timeout = 1_000;
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [main], {
    env: {
      PORT: String(port),
      OD_REGISTRY_PATH: path,
      OD_SHUTDOWN_TIMEOUT_MS: String(timeout),
      OD_DEPLOYMENT_ENV: deployment,
      OD_METRICS_PORT: String(metricsPort),
      OD_PROD_HTTP_OBSERVATION: enabled,
      OD_TRAFFIC_DRILL_ENABLED: deployment === "prod" ? "1" : undefined,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  const exited = once(child, "exit");
  const client = new AbortController();
  try {
    await once(child.stdout, "data", { signal: AbortSignal.timeout(3_000) });
    const request = get(`${origin}/mcp`, { agent: false });
    const [stream] = (await once(request, "response")) as [IncomingMessage];
    expect(stream.headers["content-type"]).toBe("text/event-stream");
    const [first] = (await once(stream, "data")) as [Buffer];
    expect(first.toString()).toBe("data: started\n\n");
    const streamEnd = once(stream, "close").catch((error: unknown) => error);

    const health = get(origin + "/healthz?key=PRIVATE_VALUE", {
      agent: false,
      headers: {
        cookie: "session=PRIVATE_VALUE",
        authorization: "Bearer PRIVATE_VALUE",
        "x-od-request-id": "PRIVATE_VALUE",
        "x-od-client-family": "PRIVATE_VALUE",
        "x-forwarded-for": "PRIVATE_VALUE",
        "user-agent": "PRIVATE_VALUE",
      },
    });
    const [received] = (await once(health, "response")) as [IncomingMessage];
    await text(received);
    const requestId = received.headers["x-od-request-id"];
    expect(Boolean(requestId)).toBe(observing);
    const scrape = get(`http://127.0.0.1:${metricsPort}/metrics`, { agent: false });
    const body = await once(scrape, "response")
      .then(([res]) => text(res))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNREFUSED") return "";
        throw error;
      });
    expect(body.includes('od_http_admitted_total{service="od-gateway"} 2')).toBe(observing);
    expect(
      body.includes(
        'od_ops_http_requests_total{surface="shell",backend="gateway",route_group="other",outcome="completed",status_class="2xx"} 1',
      ),
    ).toBe(observing);
    expect(body).not.toContain("PRIVATE_VALUE");
    expect(body).not.toContain("od_traffic_drill");
    expect(observing || body === "").toBe(true);

    const socket = connect({ port, host: "127.0.0.1", signal: client.signal });
    const responses = text(socket).catch((error: unknown) => String(error));
    socket.write("GET /api/motion/projects HTTP/1.1\r\nHost: localhost\r\n\r\n");
    const pending = await requestStarted.promise;

    const started = performance.now();
    child.kill("SIGTERM");
    await vi.waitFor(
      async () => {
        const probe = connect(port, "127.0.0.1");
        try {
          await expect(once(probe, "connect")).rejects.toMatchObject({ code: "ECONNREFUSED" });
        } finally {
          probe.destroy();
        }
      },
      { timeout: 800 },
    );

    socket.write("GET /readyz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    pending.end("completed during drain");
    expect(await responses).toMatch(
      /HTTP\/1\.1 200 OK[\s\S]*completed during drain[\s\S]*HTTP\/1\.1 503/,
    );
    expect(child.exitCode).toBeNull();
    await streamEnd;
    expect(stream.complete).toBe(false);
    await expect(exited).resolves.toEqual([0, null]);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(timeout - 50);
    expect(elapsed).toBeLessThan(timeout + 1_000);
    await streamClosed.promise;
    const events = stdout
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.filter((event) => event.outcome === "aborted")).toMatchObject(
      observing
        ? [
            {
              event: "http_request_completed",
              route_id: "proxy.mcp",
              route_matched: true,
              outcome: "aborted",
              termination_reason: "drain_timeout",
              status: 200,
            },
          ]
        : [],
    );
    expect(events).toHaveLength(observing ? 4 : 0);
    expect(stdout).not.toContain("PRIVATE_VALUE");
    for (const event of events)
      expect(event).toMatchObject({
        env: deployment,
        auth_state: "unknown",
        auth_kind: "unknown",
        identity_coverage: "not_collected",
      });
    expect(events.find((event) => event.route_id === "gateway.health")?.request_id).toBe(requestId);
  } finally {
    client.abort();
    child.kill("SIGKILL");
    await exited;
    upstream.close();
    upstream.closeAllConnections();
    await rm(tmp, { recursive: true, force: true });
  }
});

it("warns at startup when Design or OpenTV upstreams are set without OD_PROD_FULL_SITE=1", async () => {
  const port = await freePort();
  const dir = await mkdtemp(join(tmpdir(), "od-upstream-warn-"));
  const child = spawn(process.execPath, [main], {
    env: {
      PORT: String(port),
      OD_SHELL_DIR: dir,
      OD_DESIGN_UPSTREAM_URL: "http://opendesign-api.open-design.svc.cluster.local:4173",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = once(child, "exit");
  try {
    await once(child.stdout, "data", { signal: AbortSignal.timeout(3_000) });
    expect(stderr).toContain("Design/OpenTV API upstreams require OD_PROD_FULL_SITE=1");
  } finally {
    child.kill("SIGKILL");
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});

it("refuses to enable the DynamoDB pointer reader in production before listening", async () => {
  const run = await startGateway({
    OD_POINTER_DDB_ENABLED: "1",
    OD_POINTER_DDB_TABLE: "test-table",
    OD_POINTER_DDB_REGION: "us-east-1",
    OD_DEPLOYMENT_ENV: "prod",
  });
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("DynamoDB pointers require test deployment");
  expect(run.code).toBe(1);
});

describe("gateway startup: visitor consent settings", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("requires an explicit enable flag and both origin and synthetic gate", () => {
    vi.stubEnv("OD_VISITOR_CONSENT_ENABLED", undefined);
    vi.stubEnv("OD_VISITOR_CONSENT_ORIGIN", "https://apps-test.powerformer.net");
    vi.stubEnv("OD_VISITOR_CONSENT_GATE", undefined);
    expect(readVisitorConsentSettings()).toBeUndefined();
    vi.stubEnv("OD_VISITOR_CONSENT_ENABLED", "1");
    expect(readVisitorConsentSettings()).toBeUndefined();
    vi.stubEnv("OD_VISITOR_CONSENT_GATE", "synthetic-test-placeholder");
    expect(readVisitorConsentSettings()?.origin).toBe("https://apps-test.powerformer.net");
    vi.stubEnv("OD_VISITOR_CONSENT_ENABLED", "0");
    expect(readVisitorConsentSettings()).toBeUndefined();
  });
});
