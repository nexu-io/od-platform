import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { createGateway } from "./app.ts";
import { readPort, registryPath } from "./env.ts";
import { parseRegistry } from "./registry.ts";

// A bad setting stops the gateway here with one line, before it listens anywhere.
let port: number;
try {
  port = readPort();
} catch (error) {
  console.error(`od-platform gateway: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// A bad registry stops the gateway here, with every problem listed.
const registry = parseRegistry(await readFile(registryPath, "utf8"));

serve({ fetch: createGateway({ registry }).fetch, port }, (info) => {
  console.log(`od-platform gateway listening on http://localhost:${info.port}`);
});
