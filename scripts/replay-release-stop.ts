import { readFileSync } from "node:fs";
import { isRecord } from "../registry/motion-delivery.ts";
import { stopEngine } from "./lib/release-stop/engine.ts";
import { prometheusSource, sentrySource } from "./lib/release-stop/metrics.ts";
import { validStage } from "./lib/release-stop/policy.ts";

async function replay(input: unknown) {
  if (
    !isRecord(input) ||
    !validStage(input.stage) ||
    input.stage.mode !== "synthetic" ||
    !Array.isArray(input.looks) ||
    input.looks.length === 0
  )
    throw new Error("Expected a synthetic stage and replay looks");
  const engine = stopEngine(input.stage);
  let previous = input.stage.startedAt;
  const decisions = [];
  for (const look of input.looks as unknown[]) {
    if (
      !isRecord(look) ||
      typeof look.now !== "number" ||
      !Number.isSafeInteger(look.now) ||
      look.now < previous ||
      (look.incidents !== undefined && !Array.isArray(look.incidents))
    )
      throw new Error("Invalid replay look");
    const now = look.now;
    previous = now;
    decisions.push(
      await engine.poll(
        () => now,
        [prometheusSource(async () => look.prometheus), sentrySource(async () => look.sentry)],
        AbortSignal.timeout(10_000),
        look.incidents,
      ),
    );
  }
  return decisions;
}

const [flag, path, ...extra] = process.argv.slice(2);
try {
  if (flag !== "--replay-synthetic" || !path || extra.length) throw new Error("Invalid arguments");
  const decisions = await replay(JSON.parse(readFileSync(path, "utf8")));
  process.stdout.write(JSON.stringify({ mode: "synthetic", decisions }, null, 2) + "\n");
  const verdict = decisions.at(-1)?.verdict;
  process.exitCode = verdict === "STOP" ? 2 : verdict === "GO" ? 0 : 1;
} catch {
  process.stdout.write(
    JSON.stringify({ mode: "synthetic", verdict: "HOLD", reason: "invalid-replay" }) + "\n",
  );
  process.exitCode = 1;
}
