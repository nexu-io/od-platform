import { parseArgs } from "node:util";
import { join } from "node:path";
import { loadCatalog } from "./catalog.ts";
import { promote } from "./promotion.ts";
import { liveReaders } from "./readers.ts";
import { collect, differences, statusExit } from "./status.ts";
import { digest, identifier } from "./types.ts";
import { MOTION_PRODUCT } from "../../registry/motion-delivery.ts";

async function main(args: string[]) {
  const [mode, ...rest] = args;
  if (mode !== "status" && mode !== "promote-check") throw new Error("invalid command");
  const { values } = parseArgs({
    args: rest,
    options: {
      env: { type: "string" },
      app: { type: "string", default: MOTION_PRODUCT },
      json: { type: "boolean" },
      "require-converged": { type: "boolean" },
      from: { type: "string" },
      to: { type: "string" },
      digest: { type: "string" },
      catalog: { type: "string", default: join(import.meta.dirname, "catalog.json") },
      evidence: { type: "string" },
    },
  });
  const app = identifier(values.app);
  if (!app) throw new Error("invalid app");
  const catalog = loadCatalog(values.catalog);
  const lookup = (environment: string) =>
    Object.hasOwn(catalog, environment) ? catalog[environment] : null;
  const readers = liveReaders(values.evidence);
  if (mode === "status") {
    const envs = values.env?.split(",") ?? [];
    if (
      !envs.length ||
      !envs.every(identifier) ||
      new Set(envs).size !== envs.length ||
      values.from ||
      values.to ||
      values.digest
    )
      throw new Error("invalid status scope");
    const statuses = await Promise.all(
      envs.map((environment) => collect(readers, { environment, app }, lookup(environment))),
    );
    const exitCode = statusExit(statuses, values["require-converged"] ?? false);
    return { schema: 1, statuses, differences: differences(statuses), exitCode };
  }
  const from = identifier(values.from);
  const to = identifier(values.to);
  const candidate = digest(values.digest);
  if (!from || !to || from === to || !candidate || values.env || values["require-converged"])
    throw new Error("invalid promotion scope");
  const [source, target] = await Promise.all(
    [from, to].map((environment) => collect(readers, { environment, app }, lookup(environment))),
  );
  if (!source || !target) throw new Error("missing status");
  return {
    schema: 1,
    ...(await promote(
      readers,
      { environment: to, app },
      source,
      target,
      lookup(from),
      lookup(to),
      candidate,
    )),
  };
}

if (import.meta.main) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.exitCode;
  } catch {
    console.log(
      JSON.stringify({
        schema: 1,
        state: "unavailable",
        reason: "invalid arguments, catalog or provider evidence",
        exitCode: 2,
      }),
    );
    process.exitCode = 2;
  }
}
