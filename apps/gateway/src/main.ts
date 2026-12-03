import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import type { ProductRegistry } from "@open-design/contracts";
import { createGateway } from "./app.ts";

const registryPath =
  process.env.OD_REGISTRY_PATH ?? new URL("../../../registry/products.json", import.meta.url);
const registry = JSON.parse(await readFile(registryPath, "utf8")) as ProductRegistry;
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: createGateway({ registry }).fetch, port }, (info) => {
  console.log(`od-platform gateway listening on http://localhost:${info.port}`);
});
