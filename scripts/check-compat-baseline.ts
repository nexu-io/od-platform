import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { checkCompatibility } from "./lib/compat-baseline.ts";

const read = (name: string) => readFileSync(name, "utf8");
const workflow = (name: string): unknown => parse(read(".github/workflows/" + name + ".yml"));
checkCompatibility(
  workflow("ci"),
  workflow("compat-matrix"),
  JSON.parse(read("compose/compat-matrix.json")),
  JSON.parse(read("compose/motion-pin.json")),
);
console.log(
  "FF-11 OBSERVE: offline source compatibility only. Archived inputs, approval and activation evidence remain separate.",
);
