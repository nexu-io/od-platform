import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  request,
  type IncomingMessage,
  type RequestListener,
  type Server,
} from "node:http";
import { buffer } from "node:stream/consumers";
import { vi } from "vitest";
import { production as delivery } from "../../registry/production-release.ts";
import type { GatewayOptions } from "../../apps/gateway/src/app.ts";
import { readHttpTimeouts, readProductionSite } from "../../apps/gateway/src/env.ts";
import { siteMount } from "../../apps/gateway/src/production-route.ts";
import { GatewayMetrics } from "../../apps/gateway/src/gateway-metrics.ts";
import { gameFullSite } from "../../apps/gateway/src/game-full-site.ts";
import { productionRequestListener } from "../../apps/gateway/src/production-site.ts";

export const productionSettings = {
  OD_PROD_APP_DELIVERY: "1",
  OD_DEPLOYMENT_ENV: "prod",
  OD_RELEASE_DIGEST: "sha256:" + "a".repeat(64),
  OD_ASSET_ARCHIVE_BUCKET: delivery.shellBucket,
  OD_ASSET_ARCHIVE_REGION: delivery.region,
  OD_APP_ARCHIVE_PREFIX: delivery.prefix,
  AWS_ROLE_ARN: delivery.shellReader,
  AWS_WEB_IDENTITY_TOKEN_FILE: "/projected/token",
  AWS_PROFILE: undefined,
  AWS_DEFAULT_PROFILE: undefined,
  OD_POINTER_DDB_ENABLED: "1",
  OD_POINTER_DDB_TABLE: delivery.table,
  OD_POINTER_DDB_REGION: delivery.region,
  OD_POINTER_DDB_READ_ROLE_ARN: delivery.pointerReader,
};
export function configureProduction() {
  for (const [name, value] of Object.entries(productionSettings)) vi.stubEnv(name, value);
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing address");
  return new URL("http://127.0.0.1:" + address.port);
}

export const direct = "127.0.0.1/32";
export const client = "192.0.2.18";
export function siteClient(address: URL, host: string) {
  function start(path: string, headers: Record<string, string> = {}, method = "GET") {
    return request(address, {
      path,
      method,
      ...((headers.connection === "close" || headers.upgrade) && { agent: false as const }),
      headers: {
        host,
        accept: "text/html",
        "x-forwarded-for": client,
        ...headers,
      },
    });
  }
  async function read(...args: Parameters<typeof start>) {
    const req = start(...args);
    const received = once(req, "response");
    req.end();
    const [res] = (await received) as [IncomingMessage];
    const data = await buffer(res);
    return { status: res.statusCode, headers: res.headers, data, body: data.toString() };
  }
  return { read, start };
}

export async function siteUpstream(handler: RequestListener) {
  const server = createServer(handler);
  const address = await listen(server);
  return {
    server,
    address,
    directRead: (host: string, path: string, headers?: Record<string, string>, method?: string) =>
      siteClient(address, host).read(path, headers, method),
    [Symbol.dispose]() {
      server.closeAllConnections();
      server.close();
    },
  };
}

export async function productionFixture(
  flags: { forward: boolean; motion: boolean; game: boolean },
  options: GatewayOptions = { deployment: "prod", registry: { products: [] } },
  handler: RequestListener | Awaited<ReturnType<typeof siteUpstream>> = (req, res) =>
    res.writeHead(200, { "x-original": "1" }).end(req.url),
  chain = direct,
) {
  vi.stubEnv("OD_DEPLOYMENT_ENV", options.deployment);
  vi.stubEnv("OD_PROD_FULL_SITE", flags.forward ? "1" : "0");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", flags.motion ? "1" : "0");
  vi.stubEnv("OD_PROD_GAME_MOUNT", flags.game ? "1" : "0");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", chain);
  const production = readProductionSite()!;
  const original = typeof handler === "function" ? await siteUpstream(handler) : handler;
  let draining = false;
  const isDraining = () => draining;
  const mount = siteMount(production);
  const metrics = new GatewayMetrics();
  const site = gameFullSite({ production, upstream: original.address, mount }, isDraining, metrics);
  const dispatch = productionRequestListener({ ...options, isDraining }, production, false);
  const gateway = createServer(readHttpTimeouts(), (req, res) => {
    if (!site.handle(req, res)) return dispatch(req, res);
  });
  gateway.on("upgrade", site.upgrade);
  const address = await listen(gateway);
  return {
    ...siteClient(address, new URL(mount.exitOrigin).host),
    metrics,
    upstreamServer: original.server,
    drain() {
      draining = true;
    },
    [Symbol.dispose]() {
      site.close();
      gateway.closeAllConnections();
      gateway.close();
      if (typeof handler === "function") original[Symbol.dispose]();
    },
  };
}
export const studioSite = {
  origin: "https://studio-origin.open-design.ai",
  publicOrigin: "https://open-design.ai",
  proxyChain: direct + ";172.64.0.0/13,2a06:98c0::/29",
};

export function studioEnvironment(key: Buffer) {
  return {
    OD_DEPLOYMENT_ENV: "prod",
    OD_STUDIO_SAME_SITE_ENABLED: "1",
    OD_STUDIO_SITE: JSON.stringify(studioSite),
    OD_PROD_PROXY_CHAIN: studioSite.proxyChain,
    OD_PROD_FULL_SITE: "1",
    OD_PROD_GAME_MOUNT: "0",
    OD_PROD_MOTION_MOUNT: "0",
    OD_ACCOUNT_ROLLOUT: "0",
    OD_STUDIO_SAME_SITE_SIGNING_KEY: key.toString("hex"),
  };
}

export function studioProof(
  key: Buffer,
  target: string,
  method: string,
  visitor: string,
  age = 0,
  includeClient = true,
  site = studioSite,
) {
  const origin = site.publicOrigin;
  const gateway = site.origin;
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const nonce = randomBytes(16).toString("hex");
  const input = ["v2", timestamp, nonce, method, origin, gateway, target, visitor].join("\n");
  const mac = createHmac("sha256", key).update(input).digest("hex");
  return {
    "x-forwarded-host": new URL(origin).host,
    "x-forwarded-proto": "https",
    "x-forwarded-for": visitor + ", 172.64.32.10",
    "cf-connecting-ip": visitor,
    "x-original-uri": target,
    "x-od-studio-hop": "1",
    "x-od-studio-signature": ["v2", timestamp, nonce, mac].join("."),
    ...(includeClient && { "x-od-studio-client-ip": visitor }),
  };
}
