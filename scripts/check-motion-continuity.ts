import { readFileSync } from "node:fs";
import { approvedOrigin, capture, oldAsset, phases, sign } from "./lib/motion-continuity.ts";

function read(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Unable to read sanitized receipt JSON");
  }
}
const [command, ...args] = process.argv.slice(2);
if (command === "capture") {
  const [url, phase, path, hash] = args;
  const selected = phases.find((value) => value === phase);
  if (!url || !selected || args.length > 4)
    throw new Error("Supply origin, phase and optional old chunk path/hash");
  const result = await capture(approvedOrigin(url), selected, oldAsset(path, hash));
  console.log(JSON.stringify(result, null, 2));
  if (result.rows.some((row) => !["ok", "receipt-required"].includes(row.result)))
    process.exitCode = 1;
} else if (command === "sign" && args.length === 4) {
  const [baseline, precise, restored, proof] = args;
  const results = sign([read(baseline!), read(precise!), read(restored!)], read(proof!));
  console.log(JSON.stringify(results, null, 2));
  if (results.some((row) => row.result !== "pass")) process.exitCode = 1;
} else {
  throw new Error(
    "Use capture <origin> <phase> [<old-chunk> <sha256>] or sign <baseline.json> <precise.json> <restored.json> <proof.json>",
  );
}
