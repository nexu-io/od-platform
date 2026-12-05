import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { createGateway } from "./app.ts";
import { readPort, readShutdownTimeout, registryPath, shellDir } from "./env.ts";
import { parseRegistry } from "./registry.ts";

// A bad setting stops the gateway here with one line, before it listens anywhere.
let port: number;
let shutdownTimeout: number;
try {
  port = readPort();
  shutdownTimeout = readShutdownTimeout();
} catch (error) {
  console.error(`od-platform gateway: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// A bad registry stops the gateway here, with every problem listed.
const registry = parseRegistry(await readFile(registryPath, "utf8"));

let draining = false;
const app = createGateway({
  registry,
  ...(shellDir ? { shellDir } : {}),
  isDraining: () => draining,
});
const server = createServer(getRequestListener(app.fetch));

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
