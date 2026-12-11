import { readFileSync } from "node:fs";
import { isRecord } from "../registry/motion-delivery.ts";
import { readPointer } from "../apps/gateway/src/pointers/model.ts";
import { releaseGuard } from "./lib/release-stop/controller.ts";
import { prometheusSource, sentrySource } from "./lib/release-stop/metrics.ts";
import type { Incident } from "./lib/release-stop/engine.ts";

async function replay(input: unknown, mode: "shadow" | "advise") {
  if (
    !isRecord(input) ||
    !isRecord(input.pointer) ||
    typeof input.pointer.environment !== "string" ||
    typeof input.pointer.app !== "string" ||
    typeof input.cohort !== "string" ||
    !Array.isArray(input.looks) ||
    input.looks.length === 0
  )
    throw new Error("Expected synthetic pointer fixture and looks");
  const key = { environment: input.pointer.environment, app: input.pointer.app };
  const pointer = readPointer(input.pointer, key);
  let look: Record<string, unknown> = {};
  let now = 0;
  const signal = new AbortController().signal;
  const incidentReader = (channel: Incident["channel"]) => async () =>
    (Array.isArray(look.incidents) ? look.incidents : []).filter(
      (event) => isRecord(event) && event.channel === channel,
    ) as Incident[];
  const controller = releaseGuard(
    { key, cohort: input.cohort, mode },
    {
      readPointer: async () => pointer,
      sources: [
        prometheusSource(async () => look.prometheus),
        sentrySource(async () => look.sentry),
      ],
      readAlerts: incidentReader("alert"),
      probe: incidentReader("probe"),
      clock: {
        now: () => now,
        wait: async () => {
          throw new Error("Replay has no real clock");
        },
      },
      async record(event) {
        process.stdout.write(JSON.stringify(event) + "\n");
      },
    },
  );
  for (const item of input.looks as unknown[]) {
    if (
      !isRecord(item) ||
      typeof item.now !== "number" ||
      !Number.isSafeInteger(item.now) ||
      item.now < now ||
      (item.incidents !== undefined &&
        (!Array.isArray(item.incidents) ||
          !item.incidents.every(
            (event) => isRecord(event) && (event.channel === "alert" || event.channel === "probe"),
          )))
    )
      throw new Error("Invalid replay look");
    look = item;
    now = item.now;
    await controller.tick(signal);
  }
}

const [flag, path, ...extra] = process.argv.slice(2);
try {
  if ((flag !== "--shadow-synthetic" && flag !== "--advise-synthetic") || !path || extra.length)
    throw new Error("Expected an explicit non-writing replay mode");
  await replay(
    JSON.parse(readFileSync(path, "utf8")),
    flag === "--shadow-synthetic" ? "shadow" : "advise",
  );
} catch {
  process.stderr.write("Invalid synthetic guard replay\n");
  process.exitCode = 1;
}
