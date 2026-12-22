import { randomBytes } from "node:crypto";
import type { ClientRequest, IncomingMessage } from "node:http";
import { afterEach, expect, it, vi } from "vitest";

const paths = [
  "/",
  "/oauth",
  "/mcp",
  "/cloud-api/projects",
  "/cloud-api/super-agent/uploads",
  "/api/payment/webhook",
];
const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "SSE", "WebSocket"];
const edge = "172.64.32.10";
const forged = "198.51.100.42";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function status(request: ClientRequest) {
  return new Promise<number | undefined>((resolve, reject) => {
    request.once("error", reject);
    request.once("upgrade", (reply, socket) => {
      socket.destroy();
      resolve(reply.statusCode);
    });
    request.once("response", (reply) => {
      reply.resume();
      resolve(reply.statusCode);
    });
    request.end();
  });
}

it.each([false, true])(
  "validates client evidence across HTTP, streams and upgrades (Studio %s)",
  async (studio) => {
    vi.resetModules();
    vi.stubEnv("OD_STUDIO_GATEWAY", studio ? "1" : "0");
    const { productionFixture, studioEnvironment, studioSite, studioProof } =
      await import("../../../scripts/lib/production-site-fixture.ts");
    const key = randomBytes(32);
    if (studio) {
      for (const [name, value] of Object.entries(studioEnvironment(key))) vi.stubEnv(name, value);
    }
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: IncomingMessage[] = [];
    using site = await productionFixture(
      { forward: true, motion: false, game: false },
      undefined,
      (req, res) => {
        seen.push(req);
        if (req.headers.accept === "text/event-stream")
          res.writeHead(200, { "content-type": "text/event-stream" }).end("data: ok\n\n");
        else res.end();
      },
      studioSite.proxyChain,
    );
    site.upstreamServer.on("upgrade", (req, socket) => {
      seen.push(req);
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
    });
    for (const path of paths) {
      const target = studio ? "/studio" + path : path;
      for (const kind of methods) {
        const upgrade = kind === "WebSocket";
        const method = upgrade || kind === "SSE" ? "GET" : kind;
        for (const ip of ["172.65.1.2", "2a06:98c0:3600::103", "203.0.113.7"]) {
          for (const report of [ip, forged, undefined, "malformed"]) {
            const headers: Record<string, string> = {
              ...(studio
                ? { host: new URL(studioSite.origin).host, ...studioProof(key, target, method, ip) }
                : {
                    "x-forwarded-for": forged + ", 192.0.2.8, " + ip + ", " + edge,
                    forwarded: "for=" + forged,
                  }),
              "x-real-ip": forged,
              "true-client-ip": forged,
              "cf-connecting-ipv6": forged,
              "x-forwarded-client-ip": forged,
              ...(kind === "SSE" && { accept: "text/event-stream" }),
              ...(upgrade && { connection: "Upgrade", upgrade: "websocket" }),
            };
            if (report === undefined) delete headers["cf-connecting-ip"];
            else headers["cf-connecting-ip"] = report;
            const rejected = studio && report !== ip;
            const previous = seen.length;
            const code = await status(site.start(target, headers, method));
            expect([code, seen.length - previous]).toEqual(
              rejected ? [403, 0] : [upgrade ? 101 : 200, 1],
            );
            if (rejected) continue;
            const received = seen.at(-1)!;
            const expected = report === ip ? ip : edge;
            expect(received.url).toBe(target);
            expect(received.method).toBe(method);
            expect(received.headersDistinct["x-forwarded-for"]).toEqual([expected]);
            expect(received.headersDistinct["x-real-ip"]).toEqual([expected]);
            for (const name of [
              "cf-connecting-ip",
              "true-client-ip",
              "forwarded",
              "cf-connecting-ipv6",
              "x-forwarded-client-ip",
              "x-od-studio-client-ip",
              "x-od-studio-signature",
            ])
              expect(received.headers[name]).toBeUndefined();
          }
        }
      }
    }
  },
  20000,
);
