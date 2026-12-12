import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("replays both main snapshots and withholds partial or spoofed evidence", () => {
  expect(execFileSync("bash", ["scripts/test-delivery-gates.sh"], { encoding: "utf8" })).toBe("");
}, 30_000);
