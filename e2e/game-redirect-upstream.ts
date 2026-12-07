import { createServer } from "node:http";
import registry from "./game-redirect-registry.json" with { type: "json" };

const origin = new URL(registry.products[0]!.serviceUrl);
const legacyGamePath = /^\/game(?=\/|$)/;

createServer((request, response) => {
  const { pathname, search } = new URL(request.url ?? "/", origin);
  if (pathname === "/healthz") return response.end("ok");
  if (!legacyGamePath.test(pathname)) return response.writeHead(404).end();
  return response
    .writeHead(301, {
      "Cache-Control": "public, max-age=300",
      Location: pathname.replace(legacyGamePath, "/studios/game") + search,
    })
    .end();
}).listen(Number(origin.port), origin.hostname);
