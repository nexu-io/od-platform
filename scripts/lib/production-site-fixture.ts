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
import { productionOrigin } from "../../registry/production-site.ts";
import type { GatewayOptions } from "../../apps/gateway/src/app.ts";
import { readProductionSite } from "../../apps/gateway/src/env.ts";
import { productionMount } from "../../apps/gateway/src/production-route.ts";
import { gameFullSite } from "../../apps/gateway/src/game-full-site.ts";
import { productionRequestListener } from "../../apps/gateway/src/production-site.ts";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing address");
  return new URL("http://127.0.0.1:" + address.port);
}

export const direct = "127.0.0.1/32";
export const client = "192.0.2.18";
export async function productionFixture(
  flags: { forward: boolean; motion: boolean; game: boolean },
  options: GatewayOptions = { deployment: "prod", registry: { products: [] } },
  handler: RequestListener = (req, res) => res.writeHead(200, { "x-original": "1" }).end(req.url),
  chain = direct,
) {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_FULL_SITE", flags.forward ? "1" : "0");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", flags.motion ? "1" : "0");
  vi.stubEnv("OD_PROD_GAME_MOUNT", flags.game ? "1" : "0");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", chain);
  const production = readProductionSite()!;
  const upstreamServer = createServer(handler);
  const upstream = await listen(upstreamServer);
  let draining = false;
  const isDraining = () => draining;
  const site = gameFullSite({ production, upstream, mount: productionMount }, isDraining);
  const dispatch = productionRequestListener({ ...options, isDraining }, production, false);
  const gateway = createServer((req, res) => {
    if (!site.handle(req, res)) return dispatch(req, res);
  });
  gateway.on("upgrade", site.upgrade);
  const address = await listen(gateway);
  function start(path: string, headers: Record<string, string> = {}, method = "GET") {
    return request(address, {
      path,
      method,
      headers: {
        host: new URL(productionOrigin).host,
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
  return {
    read,
    start,
    upstreamServer,
    drain() {
      draining = true;
    },
    [Symbol.dispose]() {
      site.close();
      for (const server of [gateway, upstreamServer]) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}
