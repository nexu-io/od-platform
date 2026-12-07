import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { createGateway } from "./app.ts";
import {
  alphaSsrClient,
  alphaSsrServer,
  campaignsPath,
  productSsrEnabled,
  readPort,
  readShellHeaders,
  readShutdownTimeout,
  registryPath,
  shellDir,
  shellSsrEnabled,
} from "./env.ts";
import { loadShellSsr } from "./shell-ssr.ts";
import { parseRegistry } from "./registry.ts";

// A bad setting stops the gateway here with one line, before it listens anywhere.
let port: number;
let shutdownTimeout: number;
let shellHeaders: ReturnType<typeof readShellHeaders>;
try {
  port = readPort();
  shutdownTimeout = readShutdownTimeout();
  shellHeaders = readShellHeaders();
} catch (error) {
  console.error(`od-platform gateway: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// A bad registry stops the gateway here, with every problem listed.
const registry = parseRegistry(await readFile(registryPath, "utf8"));

let draining = false;
const productOptions = productSsrEnabled
  ? {
      fetchPublic: fetch,
      services: new Map(
        registry.products.flatMap(({ name, serviceUrl }) =>
          serviceUrl ? [[name, serviceUrl] as const] : [],
        ),
      ),
      ...(alphaSsrServer &&
        alphaSsrClient && { alphaRemote: { server: alphaSsrServer, client: alphaSsrClient } }),
    }
  : undefined;
const shellSsr =
  shellSsrEnabled && shellDir ? await loadShellSsr(shellDir, productOptions) : undefined;
const app = createGateway({
  registry,
  campaignsPath,
  ...(shellDir ? { shellDir } : {}),
  shellHeaders,
  ...(shellSsr ? { shellSsr } : {}),
  isDraining: () => draining,
});
const handleRequest = getRequestListener(app.fetch);
const requestsBySocket = new WeakMap<Socket, { pending: number }>();
const server = createServer((request, response) => {
  const { socket } = request;
  let requests = requestsBySocket.get(socket);
  if (!requests) {
    requests = { pending: 0 };
    requestsBySocket.set(socket, requests);
  }
  requests.pending += 1;
  response.once("finish", () => {
    requests.pending -= 1;
    if (draining && requests.pending === 0) socket.destroySoon();
  });
  return handleRequest(request, response);
});

process.on("SIGTERM", () => {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => server.closeAllConnections(), shutdownTimeout);
  server.close((error) => {
    clearTimeout(deadline);
    process.exit(error ? 1 : 0);
  });
});

server.listen(port, () => {
  console.log(`od-platform gateway listening on http://localhost:${port}`);
});
