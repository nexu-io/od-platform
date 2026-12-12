import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it.each(["main", "a".repeat(40), "../openmotion", "a".repeat(40) + "\n"])(
  "rejects unapproved Motion refs %j",
  (ref) => {
    expect(spawnSync("bash", ["scripts/fetch-motion-ci.sh", ref]).status).toBe(1);
  },
);

it.each(["ci", "compat-matrix"])("uses anonymous pinned acquisition in %s", (workflow) => {
  const text = readFileSync(".github/workflows/" + workflow + ".yml", "utf8");
  expect(text).toContain('bash scripts/fetch-motion-ci.sh "$MOTION_COMMIT"');
  expect(text).not.toContain("repository: nexu-io/openmotion");
});

it("keeps fetch-only changes in the compatibility workflow", () => {
  expect(readFileSync(".github/workflows/compat-matrix.yml", "utf8")).toContain(
    '      - "scripts/fetch-motion-ci.sh"',
  );
});
