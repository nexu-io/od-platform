import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
  siteClient,
  siteUpstream,
  studioEnvironment,
  studioSite,
  studioProof,
} from "../lib/production-site-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";

const markers = ["OD_STUDIO_SAME_SITE_SIGNING_KEY", "sameSiteRouter", "sameSiteOrigin"];
const testOrigin = "https://open-design.powerformer.net";
const client = "203.0.113.32";
const path = "/studio/cloud-api/projects?q=a%20b&q=%2B";

async function build(directory: string, studio = false) {
  expect(readFileSync("Dockerfile", "utf8")).toContain("ARG OD_STUDIO_GATEWAY=0");
  const cwd = resolve("apps/gateway");
  const out = join(directory, "dist");
  await promisify(execFile)(join(cwd, "node_modules/.bin/tsdown"), ["--out-dir", out], {
    cwd,
    env: {
      PATH: dirname(process.execPath) + ":/usr/bin:/bin",
      OD_PROD_REMOTE_HOST: "1",
      ...(studio && { OD_STUDIO_GATEWAY: "1" }),
    },
  });
  const main = join(out, "main.mjs");
  const bundle = readFileSync(main, "utf8");
  expect(bundle).not.toMatch(
    /OD_STUDIO_GATEWAY|OD_STUDIO_ONLY|OD_SM_TEST_GATEWAY|OD_INCLUDE_SAME_SITE|OD_PROD_REMOTE_HOST/u,
  );
  return { main, included: markers.filter((marker) => bundle.includes(marker)) };
}

it("strips same-site routing from the production remote gateway", async () => {
  using temp = tempDirectory("od-prod-bundle-");
  const { included, main } = await build(temp.path);
  symlinkSync(resolve("apps/gateway/node_modules"), join(temp.path, "node_modules"), "dir");
  await expect(
    promisify(execFile)(process.execPath, [main], {
      env: { ...studioEnvironment(randomBytes(32)), OD_STUDIO_GATEWAY: "1" },
      timeout: 5000,
    }),
  ).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining("OD_STUDIO_SAME_SITE_ENABLED"),
  });
  expect(included).toEqual([]);
}, 30000);

function headers(key: Buffer, age = 0, includeClient = true, target = path, method = "GET") {
  return studioProof(key, target, method, client, age, includeClient);
}

it("checks the Router v2 MAC before proxying HTTP and WebSocket requests", async () => {
  const host = new URL(studioSite.origin).host;
  const origin = studioSite.publicOrigin;
  using temp = tempDirectory("od-studio-bundle-");
  const { main, included } = await build(temp.path, true);
  expect(included).toEqual(["OD_STUDIO_SAME_SITE_SIGNING_KEY", "sameSiteRouter"]);
  symlinkSync(resolve("apps/gateway/node_modules"), join(temp.path, "node_modules"), "dir");
  const key = randomBytes(32);
  const preview = randomBytes(32);
  const received: unknown[] = [];
  using upstream = await siteUpstream((req, res) => {
    received.push([req.url, req.headers["x-forwarded-for"], req.headers["x-od-public-origin"]]);
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Origin", "https://apps.open-design.ai");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Max-Age", "86400");
    }
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("Set-Cookie", "omm_session=updated; Secure");
    res.end("from upstream");
  });
  const reserve = createServer().listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  reserve.close();
  if (!address || typeof address === "string") throw new Error("Missing gateway port");
  const port = String(address.port);
  const redirect = `import { Agent } from "node:http";
    import { connect } from "node:net";
    Agent.prototype.createConnection = () => connect(${upstream.address.port}, "127.0.0.1");`;
  const child = spawn(
    process.execPath,
    ["--import", "data:text/javascript," + encodeURIComponent(redirect), main],
    {
      env: {
        PORT: port,
        NODE_ENV: "production",
        OD_SHUTDOWN_DELAY_MS: "0",
        OD_REGISTRY_PATH: resolve("registry/products.json"),
        OD_CAMPAIGNS_PATH: resolve("registry/campaigns.json"),
        ...studioEnvironment(key),
      },
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 15000,
    },
  );
  const stopped = once(child, "exit");
  try {
    const output = createInterface({ input: child.stdout });
    const ready = await Promise.race([once(output, "line"), stopped]);
    expect(ready[0]).toContain("gateway listening");
    const gateway = siteClient(new URL("http://127.0.0.1:" + port), host);
    const signed = headers(key);
    expect(await gateway.read(path, signed)).toMatchObject({
      status: 200,
      body: "from upstream",
    });
    expect((await gateway.read(path, headers(preview))).status).toBe(403);
    expect((await gateway.read(path, headers(key, 0, false))).status).toBe(403);
    expect((await gateway.read(path, headers(key, 61))).status).toBe(403);
    expect((await gateway.read(path, signed)).status).toBe(403);
    for (const probe of ["/healthz", "/readyz"]) {
      expect((await gateway.read(probe, { "x-forwarded-for": "" })).status).toBe(200);
      expect((await gateway.read(probe)).status).toBe(400);
    }
    for (const other of [
      "/",
      "/studio-assets/game.js",
      "/auth/session",
      "/cloud-api/ws",
      "/studio/../login",
      "/studio/%2e%2e/login",
      "/studio/%252e%252e/login",
      "/studio//auth",
      "/studio/%5cblocked",
      "/studio/%00",
    ]) {
      expect(
        (await gateway.read(other, headers(key, 0, true, other))).status,
      ).toBeGreaterThanOrEqual(400);
    }
    expect(received).toEqual([[path, client, origin]]);
    await checkProduction(gateway, upstream, key);
  } finally {
    child.kill();
    await stopped;
  }
}, 30000);

async function checkProduction(
  gateway: ReturnType<typeof siteClient>,
  upstream: Awaited<ReturnType<typeof siteUpstream>>,
  key: Buffer,
) {
  const sign = (target = path) => headers(key, 0, true, target);
  const upgrade = { connection: "Upgrade", upgrade: "websocket" };
  for (const report of ["", "192.0.2.1"]) {
    const proof = { ...sign(), "cf-connecting-ip": report };
    const seen = once(upstream.server, "request");
    expect((await gateway.read(path, proof)).status).toBe(200);
    const [request] = await seen;
    expect(request.headers).toMatchObject({ "x-forwarded-for": client, "x-real-ip": client });
    expect(request.headers["cf-connecting-ip"]).toBeUndefined();
    let hits = 0;
    const record = () => {
      hits++;
    };
    upstream.server.on("request", record);
    try {
      for (const invalid of [
        proof,
        { ...headers(key, 61), "cf-connecting-ip": report },
        { ...sign(), "cf-connecting-ip": report, "x-od-studio-signature": "invalid" },
      ])
        expect((await gateway.read(path, invalid)).status).toBe(403);
      expect(hits).toBe(0);
    } finally {
      upstream.server.off("request", record);
    }
  }
  for (const extra of [
    { host: "apps.open-design.ai" },
    { forwarded: "host=attacker.invalid" },
    { "x-forwarded-proto": "http" },
    { "x-forwarded-for": client },
    { "x-od-studio-signature": "invalid" },
    { "x-forwarded-host": new URL(testOrigin).host },
    { "x-forwarded-for": client + ", 172.64.32.10, 10.10.0.2" },
    { "x-forwarded-for": client + ", 192.0.2.1" },
    { "x-od-studio-hop": "0" },
    { "x-original-uri": "/studio/" },
    { "x-od-studio-client-ip": "192.0.2.1" },
  ])
    expect((await gateway.read(path, { ...sign(), ...extra })).status).toBe(403);
  expect((await gateway.read(path)).status).toBe(403);
  expect((await gateway.read(path, upgrade)).status).toBe(403);
  const host = new URL(studioSite.origin).host;
  const cookie = "om_session=a; omm_session=b";
  const expected = {
    host,
    cookie,
    "x-forwarded-host": host,
    "x-forwarded-proto": "https",
    "x-forwarded-for": client,
    "x-real-ip": client,
    "x-od-public-origin": studioSite.publicOrigin,
  };
  for (const target of ["/studio", "/studio/auth/session?from=%2Fstudio"]) {
    const seen = once(upstream.server, "request");
    expect((await gateway.read(target, { ...sign(target), cookie })).status).toBe(200);
    const [request] = await seen;
    expect(request.url).toBe(target);
    expect(request.headers).toMatchObject(expected);
    expect(Object.keys(request.headers).filter((name) => name.startsWith("x-od-studio-"))).toEqual(
      [],
    );
  }
  for (const [target, method] of [
    ["/studio/auth/session", "GET"],
    ["/studio/auth/logout", "POST"],
    ["/studio/auth/logout", "OPTIONS"],
    ["/studio/auth/session", "OPTIONS"],
  ] as const) {
    const crossOrigin = "https://apps.open-design.ai";
    const proof = headers(key, 0, true, target, method);
    const seen = once(upstream.server, "request");
    const result = await gateway.read(
      target,
      {
        ...proof,
        origin: crossOrigin,
        cookie,
        "x-od-public-origin": "https://attacker.invalid",
        ...(method === "OPTIONS" && {
          "access-control-request-method": target.endsWith("logout") ? "POST" : "GET",
        }),
      },
      method,
    );
    expect(result.status).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.headers["set-cookie"]).toEqual(["omm_session=updated; Secure"]);
    const [incoming] = await seen;
    expect(incoming.method).toBe(method);
    expect(incoming.url).toBe(target);
    expect(incoming.headers).toMatchObject({ ...expected, origin: crossOrigin });
    expect(incoming.headers["x-original-uri"]).toBeUndefined();
    const preflight = method === "OPTIONS";
    const requested = target.endsWith("logout") ? "POST" : "GET";
    expect(incoming.headers["access-control-request-method"]).toBe(
      preflight ? requested : undefined,
    );
    expect(result.headers["access-control-allow-origin"]).toBe(preflight ? crossOrigin : undefined);
    expect(result.headers["access-control-allow-credentials"]).toBe(preflight ? "true" : undefined);
    expect(result.headers["access-control-max-age"]).toBeUndefined();
    expect((await gateway.read(target, {}, method)).status).toBe(403);
    expect((await gateway.read(target, headers(key, 0, true, target, "PUT"), method)).status).toBe(
      403,
    );
  }
  upstream.server.once("upgrade", (request, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    socket.on("end", () => socket.end());
    expect(request.headers).toMatchObject(expected);
  });
  const request = gateway.start(path, { ...sign(), ...upgrade, cookie });
  const upgraded = once(request, "upgrade");
  request.end();
  const [, socket] = await upgraded;
  socket.destroy();
}
