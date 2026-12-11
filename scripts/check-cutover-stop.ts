import { readFileSync } from "node:fs";
import { evaluateCutover } from "./lib/cutover-stop.ts";

const [flag, path, ...extra] = process.argv.slice(2);
let input: unknown;
if ((flag === "--evaluate" || flag === "--replay-synthetic") && path && !extra.length) {
  try {
    input = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    input = undefined;
  }
}
const result = evaluateCutover(
  input,
  Date.now(),
  flag === "--replay-synthetic" ? "synthetic" : "observed",
);
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
process.exitCode = result.verdict === "GO" ? 0 : result.verdict === "STOP" ? 2 : 1;
