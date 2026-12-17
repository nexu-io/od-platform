import { getRequestListener } from "@hono/node-server";
import type { RequestListener } from "node:http";
import { createGateway, type GatewayOptions } from "./app.ts";
import { clientScope } from "./client-scope.ts";
import { clientIp, overlayProbe } from "./game-full-site.ts";

export function gatewayListener(
  options: GatewayOptions,
  overrideGlobalObjects = true,
): RequestListener {
  const { mount, ogsdTrusted } = options;
  const listen = (input: GatewayOptions) =>
    getRequestListener(createGateway(input).fetch, { overrideGlobalObjects });
  if (!mount?.testOverlay || !ogsdTrusted) return listen(options);
  const { client, scoped } = clientScope(options, new URL(mount.exitOrigin));
  const handler = listen(scoped);
  return (request, response) => {
    if (overlayProbe(request)) return handler(request, response);
    const ip = clientIp(request, ogsdTrusted);
    if (!ip) return response.writeHead(400).end();
    return client.run(ip, handler, request, response);
  };
}
