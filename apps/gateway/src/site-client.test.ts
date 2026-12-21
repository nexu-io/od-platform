import { afterEach, expect, it, vi } from "vitest";
import { direct, productionFixture } from "../../../scripts/lib/production-site-fixture.ts";

vi.mock(import("./env.ts"), async (original) => ({
  ...(await original()),
  observationEnv: undefined,
}));

const forward = { forward: true, motion: false, game: false };
const chain = direct + ";162.158.0.0/15,2a06:98c0::/29,192.0.2.0/24";
const edge = "162.158.0.4";
const worker = "2a06:98c0:3600::103";

function headers(ip: string, via = edge) {
  return { "x-forwarded-for": ip + ", " + via, "cf-connecting-ip": ip };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("forwards a corroborated Cloudflare client on the passthrough home page", async () => {
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  using site = await productionFixture(
    forward,
    undefined,
    (req, res) => {
      res.end(
        JSON.stringify([
          req.headers["x-forwarded-for"],
          req.headers["x-real-ip"],
          req.headers["cf-connecting-ip"],
        ]),
      );
    },
    chain,
  );
  for (const ip of [worker, "162.159.1.2"]) {
    const reply = await site.read("/", {
      ...headers(ip, "2a06:98c0::2"),
      "x-forwarded-for": "ignored, " + ip + " , 2a06:98c0::2",
      "user-agent": "WebIsWildBot/1.0",
    });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual([ip, ip, null]);
    expect(logs.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({
      event: "game_cloudflare_client_ip",
      hop_class: ip === worker ? "cloudflare_ipv6" : "cloudflare_ipv4",
    });
  }
});

it("keeps proxy-range rejection outside the corroborated home page case", async () => {
  using site = await productionFixture(forward, undefined, undefined, chain);
  const client = headers(worker);
  for (const invalid of [
    { "x-forwarded-for": client["x-forwarded-for"] },
    { ...client, "cf-connecting-ip": edge },
    headers("192.0.2.1"),
    headers(worker, "192.0.2.1"),
    headers("127.0.0.1"),
    { ...client, connection: "Upgrade", upgrade: "websocket" },
  ])
    expect((await site.read("/", invalid)).status).toBe(400);
  for (const path of ["/auth", "/api/game", "/mcp/", "/?download=1"])
    expect((await site.read(path, client)).status).toBe(400);
  expect((await site.read("/", client, "POST")).status).toBe(400);
  using single = await productionFixture(forward, undefined, undefined, direct + ",2a06:98c0::/29");
  expect((await single.read("/", { ...client, "x-forwarded-for": worker })).status).toBe(400);
  using mounted = await productionFixture({ ...forward, game: true }, undefined, undefined, chain);
  expect((await mounted.read("/", client)).status).toBe(400);
});

it("classifies failed hops without raw input when detailed observation is off", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  using site = await productionFixture(forward, undefined, undefined, chain);
  for (const [xff, reason, hop, kind] of [
    ["", "proxy_chain", "proxy", "empty"],
    ["203.0.113.6, " + edge + ":443", "proxy_chain", "proxy", "malformed"],
    ["203.0.113.6, 2001:db8::2", "proxy_chain", "proxy", "ipv6"],
    [edge, "invalid_client", "client", "missing"],
    ["[2001:db8::1], " + edge, "invalid_client", "client", "malformed"],
    ["::, " + edge, "invalid_client", "client", "unspecified"],
    ["203.0.113.6, " + edge, "conflicting_client", "client", "ipv4"],
    [worker + ", " + edge, "proxy_range", "client", "cloudflare_ipv6"],
  ] as const) {
    const reply = await site.read("/", {
      "x-forwarded-for": xff,
      "cf-connecting-ip": "203.0.113.9",
    });
    expect(reply.status).toBe(400);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toEqual({
      event: "game_unknown_client_ip",
      total: warnings.mock.calls.length,
      reason,
      hop,
      hop_class: kind,
      ...(reason === "proxy_range" && { cf_report: "conflicting" }),
    });
  }
});
