import { readFileSync } from "node:fs";
import { evaluateCutover } from "./lib/cutover-stop.ts";

const [flag, path, ...extra] = process.argv.slice(2);
let input: unknown;
if (flag === "--evaluate" && path && !extra.length) {
  try {
    input = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    input = undefined;
  }
}
const result = evaluateCutover(input);
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
process.exitCode = result.verdict === "GO" ? 0 : result.verdict === "STOP" ? 2 : 1;
