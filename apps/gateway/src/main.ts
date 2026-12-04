import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import type { ProductRegistry } from "@open-design/contracts";
import { createGateway } from "./app.ts";
import { port, registryPath } from "./env.ts";

const registry = JSON.parse(await readFile(registryPath, "utf8")) as ProductRegistry;

serve({ fetch: createGateway({ registry }).fetch, port }, (info) => {
  console.log(`od-platform gateway listening on http://localhost:${info.port}`);
});
