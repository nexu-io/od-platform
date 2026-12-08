import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { metricsRegistry } from "../apps/shell/src/tracking/metrics-registry.ts";
import { metricEmissions } from "./lib/metric-emissions.ts";

const definitions = new Map<string, (typeof metricsRegistry)[number]>(
  metricsRegistry.map((entry) => [entry.eventName, entry]),
);
const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "apps", "packages"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(
    (path) =>
      /\/src\/.*\.[tj]sx?$/u.test(path) && !/\.(?:test|spec|mock|fixture)\.[tj]sx?$/u.test(path),
  );
const seen = new Set<string>();
const errors: string[] = [];
const observations: string[] = [];
for (const path of new Set(files)) {
  for (const emission of metricEmissions(path, readFileSync(path, "utf8"))) {
    seen.add(emission.name);
    const definition = definitions.get(emission.name);
    const location = `${path}:${emission.line} ${emission.name}`;
    if (!definition) errors.push(`${location}: metric is not registered`);
    else {
      const missing = definition.payloadSchema.filter(
        (label) =>
          !emission.labels.includes(label) ||
          (emission.name.startsWith("od.shell.") &&
            !definition.allowedAttributes.some((allowed) => allowed === label)),
      );
      if (missing.length)
        observations.push(`${location}: missing or unproven labels ${missing.join(", ")}`);
    }
  }
}
for (const name of definitions.keys()) {
  if (!seen.has(name)) errors.push(`${name}: registered metric has no emitter`);
}
if (definitions.size !== metricsRegistry.length) errors.push("Duplicate metric registration");
for (const observation of observations) console.log(`FF-14 OBSERVE: ${observation}`);
for (const error of errors) console.error(`FF-14: ${error}`);
console.log(
  `FF-14: ${seen.size} metric emissions/families; ${observations.length} label gaps (snapshot attribution and envelope verification pending)`,
);
if (errors.length) process.exitCode = 1;
