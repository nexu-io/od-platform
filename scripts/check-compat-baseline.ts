import { readFileSync } from "node:fs";
import { isRecord } from "../registry/motion-delivery.ts";

const workflow = readFileSync(".github/workflows/compat-matrix.yml", "utf8");
const paths =
  /^  pull_request:\s*\n    paths:\s*\n((?:      - "[^"\n]+"\s*\n)+)/mu.exec(workflow)?.[1] ?? "";
const filters = paths.split("\n").map((line) => line.trim());
const required = ["apps/gateway/**", "registry/**", "scripts/releases/**"];
const missing = required.filter((path) => !filters.includes(`- "${path}"`));
const pins: unknown = JSON.parse(readFileSync("compose/compat-matrix.json", "utf8"));
const commit = (value: unknown) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
if (
  missing.length ||
  !isRecord(pins) ||
  !commit(pins.previousMotionCommit) ||
  !commit(pins.previousShellCommit)
) {
  console.error(
    `FF-11: missing compatibility filters: ${missing.join(", ") || "none"}; previous shell and Motion commit pins must be immutable SHAs`,
  );
  process.exitCode = 1;
}
console.log(
  "FF-11 OBSERVE: compatibility matrix currently rebuilds pinned source commits; archived digest inputs, serving/rollback inventory coverage and activation evidence are pending T2-18.",
);
