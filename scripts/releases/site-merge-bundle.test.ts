import { execFile, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { parse } from "yaml";
import {
  direct,
  siteClient,
  siteUpstream,
  studioEnvironment,
  studioSite,
} from "../lib/production-site-fixture.ts";
import { config } from "../lib/test-site-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";

const markers = ["OD_STUDIO_SAME_SITE_SIGNING_KEY", "sameSiteRouter", "sameSiteOrigin"];
const testOrigin = "https://open-design.powerformer.net";
const client = "203.0.113.32";
const path = "/studio/cloud-api/projects?q=a%20b&q=%2B";
const chain = direct + ";10.10.0.0/24;172.64.0.0/13";

async function build(directory: string, workflow: string, studio = false) {
  const { jobs } = parse(readFileSync(".github/workflows/" + workflow + ".yml", "utf8"));
  const run: string = jobs.build.steps.find((step: { id?: string }) => step.id === "build").run;
  expect(run).toContain("--build-arg OD_PROD_REMOTE_HOST=1");
  const sameSite = run.includes("--build-arg OD_SM_TEST_GATEWAY=1");
  expect(readFileSync("Dockerfile", "utf8")).toContain("ARG OD_SM_TEST_GATEWAY=0");
  expect(run).not.toContain("--build-arg OD_STUDIO_GATEWAY=1");
  expect(readFileSync("Dockerfile", "utf8")).toContain("ARG OD_STUDIO_GATEWAY=0");
  const cwd = resolve("apps/gateway");
  const out = join(directory, "dist");
  await promisify(execFile)(join(cwd, "node_modules/.bin/tsdown"), ["--out-dir", out], {
    cwd,
    env: {
      PATH: dirname(process.execPath) + ":/usr/bin:/bin",
      OD_PROD_REMOTE_HOST: "1",
      ...(studio && { OD_STUDIO_GATEWAY: "1" }),
      ...(sameSite && { OD_SM_TEST_GATEWAY: "1" }),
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
  const { included } = await build(temp.path, "production-gateway");
  expect(included).toEqual([]);
}, 30000);

function headers(production: boolean, key: Buffer, age = 0, includeClient = true, target = path) {
  const origin = production ? studioSite.publicOrigin : testOrigin;
  const gateway = production ? studioSite.origin : config.origin;
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const nonce = randomBytes(16).toString("hex");
  const input = ["v2", timestamp, nonce, "GET", origin, gateway, target, client].join("\n");
  const mac = createHmac("sha256", key).update(input).digest("hex");
  return {
    "x-forwarded-host": new URL(origin).host,
    "x-forwarded-proto": "https",
    "x-forwarded-for": client + (production ? ", 172.64.32.10" : ", 172.64.32.10, 10.10.0.2"),
    "cf-connecting-ip": client,
    "x-original-uri": target,
    "x-od-studio-hop": "1",
    "x-od-studio-signature": ["v2", timestamp, nonce, mac].join("."),
    ...(includeClient && { "x-od-studio-client-ip": client }),
  };
}

it.each(["sm Test", "production"])(
  "checks the Router v2 MAC in the %s Studio bundle before forwarding",
  async (mode) => {
    const production = mode === "production";
    const host = new URL(production ? studioSite.origin : config.origin).host;
    const origin = production ? studioSite.publicOrigin : testOrigin;
    using temp = tempDirectory("od-studio-bundle-");
    const { main, included } = await build(
      temp.path,
      production ? "production-gateway" : "site-merge-gateway",
      production,
    );
    expect(included).toEqual(
      production ? ["OD_STUDIO_SAME_SITE_SIGNING_KEY", "sameSiteRouter"] : markers,
    );
    symlinkSync(resolve("apps/gateway/node_modules"), join(temp.path, "node_modules"), "dir");
    const key = randomBytes(32);
    const preview = randomBytes(32);
    const received: unknown[] = [];
    using upstream = await siteUpstream((req, res) => {
      received.push([req.url, req.headers["x-forwarded-for"], req.headers["x-od-public-origin"]]);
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
          ...(production
            ? studioEnvironment(key)
            : {
                OD_DEPLOYMENT_ENV: "test",
                OD_TEST_SITE_HOST: host,
                OD_STUDIO_SITE: JSON.stringify({ ...config, proxyChain: chain }),
                OD_PROD_PROXY_CHAIN: chain,
                OD_PROD_FULL_SITE: "1",
                OD_PROD_MOTION_MOUNT: "0",
                OD_PROD_GAME_MOUNT: "0",
                OD_STUDIO_ROUTER_SIGNING_KEY: preview.toString("hex"),
                OD_STUDIO_SAME_SITE_SIGNING_KEY: key.toString("hex"),
              }),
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
      const signed = headers(production, key);
      expect(await gateway.read(path, signed)).toMatchObject({
        status: 200,
        body: "from upstream",
      });
      expect((await gateway.read(path, headers(production, preview))).status).toBe(403);
      expect((await gateway.read(path, headers(production, key, 0, false))).status).toBe(403);
      expect((await gateway.read(path, headers(production, key, 61))).status).toBe(403);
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
      ]) {
        expect(
          (await gateway.read(other, headers(production, key, 0, true, other))).status,
        ).toBeGreaterThanOrEqual(400);
      }
      expect(received).toEqual([[path, client, origin]]);
      if (production) await checkProduction(gateway, upstream, key);
    } finally {
      child.kill();
      await stopped;
    }
  },
  30000,
);

async function checkProduction(
  gateway: ReturnType<typeof siteClient>,
  upstream: Awaited<ReturnType<typeof siteUpstream>>,
  key: Buffer,
) {
  const sign = (target = path) => headers(true, key, 0, true, target);
  const upgrade = { connection: "Upgrade", upgrade: "websocket" };
  for (const extra of [
    { host: "apps.open-design.ai" },
    { "x-forwarded-host": new URL(testOrigin).host },
    { "x-forwarded-for": client + ", 172.64.32.10, 10.10.0.2" },
    { "x-forwarded-for": client + ", 192.0.2.1" },
    { "cf-connecting-ip": "192.0.2.1" },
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
