import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { createGateway } from "./app.ts";
import { port, registryPath } from "./env.ts";
import { parseRegistry } from "./registry.ts";

// A bad registry stops the gateway here, with every problem listed.
const registry = parseRegistry(await readFile(registryPath, "utf8"));

serve({ fetch: createGateway({ registry }).fetch, port }, (info) => {
  console.log(`od-platform gateway listening on http://localhost:${info.port}`);
});
