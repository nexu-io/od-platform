import { completionLog } from "./request-observation.ts";
import { once } from "node:events";
import { createServer, maxHeaderSize, type RequestListener } from "node:http";
import { connect } from "node:net";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";
import { attachSiteErrors, SiteResponse } from "./site-response.ts";

vi.mock(import("./env.ts"), async (original) => ({
  ...(await original()),
  observationEnv: "prod" as const,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function listen(handler: RequestListener) {
  const server = createServer({ ServerResponse: SiteResponse }, handler);
  attachSiteErrors(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing address");
  return {
    open: () => connect(address.port, "127.0.0.1"),
    [Symbol.dispose]() {
      server.closeAllConnections();
      server.close();
    },
  };
}

const overflow =
  "GET / HTTP/1.1\r\nHost: localhost\r\nCookie: PRIVATE_VALUE" + "x".repeat(maxHeaderSize);

it.each([
  [431, overflow, ""],
  [400, "GET / HTTP/1.1", "0\r\n\r\n"],
  [400, "BAD REQUEST", ""],
  [
    417,
    "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nExpect: unsupported",
    "0\r\n\r\n",
  ],
] as const)("correlates early HTTP %i without logging raw input", async (status, raw, body) => {
  const log = vi.spyOn(completionLog, "write").mockImplementation(() => {});
  const handle = vi.fn<RequestListener>();
  using server = await listen(handle);
  const socket = server.open();
  const received = text(socket);
  socket.write(raw + "\r\n\r\n");
  const response = await received;
  expect(response).toMatch(new RegExp("^HTTP/1.1 " + status + " ", "u"));
  const id = /\r\nX-OD-Request-Id: ([a-f0-9-]{36})\r\n/iu.exec(response)?.[1];
  expect(id).toBeTruthy();
  expect(response).toContain("Connection: close\r\n");
  expect(response.slice(response.indexOf("\r\n\r\n") + 4)).toBe(body);
  expect(handle).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledTimes(1);
  const line = String(log.mock.calls[0]?.[0]);
  expect(line).not.toContain("PRIVATE_VALUE");
  expect(JSON.parse(line)).toMatchObject({ request_id: id, status, upstream_status: null });
});

it("does not append a parser error to a streaming response", async () => {
  using server = await listen((_req, res) => res.write("first"));
  const socket = server.open();
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
  const [first] = await once(socket, "data");
  expect(String(first)).toContain("first");
  const rest = text(socket);
  socket.write(overflow + "\r\n\r\n");
  expect(await rest).toBe("");
});

it("correlates upstream errors and local drain responses outside the HTTP request listener", async () => {
  const log = vi.spyOn(completionLog, "write").mockImplementation(() => {});
  const flags = { forward: true, motion: false, game: false };
  using site = await productionFixture(flags, undefined, (req, res) => {
    res.writeHead(Number(req.url?.slice(1)), { "X-OD-Request-Id": "upstream" }).end("Game");
  });
  const ray = "0123456789abcdef-LAX";
  const trace = "Self=1-67891233-1234567890abcdef12345678;Root=1-67891233-abcdef012345678912345678";
  const ids = new Set();
  for (const status of [414, 431, 503]) {
    if (status === 503) site.drain();
    const result = await site.read("/" + status, { "cf-ray": ray, "x-amzn-trace-id": trace });
    const id = result.headers["x-od-request-id"];
    expect(id).toMatch(/^[a-f0-9-]{36}$/u);
    ids.add(id);
    expect(result.status).toBe(status);
    expect(result.body).toBe(status === 503 ? "" : "Game");
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({
      event: "game_forward",
      status,
      request_id: id,
      upstream_status: status === 503 ? null : status,
      alb_trace: trace,
      edge_ids_verified: false,
      cf_ray: ray,
    });
  }
  expect(ids.size).toBe(3);
  expect(log).toHaveBeenCalledTimes(3);
});

it("correlates rejected Cloudflare requests with a bounded namespace", async () => {
  const log = vi.spyOn(completionLog, "write").mockImplementation(() => {});
  const visitor = "2a06:98c0:3600::103";
  using site = await productionFixture(
    { forward: true, motion: false, game: false },
    undefined,
    undefined,
    "127.0.0.1/32;162.158.0.0/15,2a06:98c0::/29",
  );
  for (const extra of [
    { host: "wrong.example" },
    { connection: "Upgrade", upgrade: "websocket" },
  ] as const) {
    const result = await site.read(
      "/oauth?private=value",
      {
        ...extra,
        "x-forwarded-for": visitor + ", 162.158.0.4",
        "cf-connecting-ip": visitor,
      },
      "POST",
    );
    expect(result.status).toBe(400);
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(line).not.toContain(visitor);
    expect(line).not.toContain("private");
    expect(JSON.parse(line)).toMatchObject({
      request_id: result.headers["x-od-request-id"],
      status: 400,
      cloudflare_egress: true,
      route_namespace: "oauth",
    });
  }
});
