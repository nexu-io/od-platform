import { describe, expect, it } from "vitest";
import { lintScopeViolations } from "./lint-scope.ts";

const check = (tracked: string[], ignoredTracked: string[] = []) =>
  lintScopeViolations({ tracked, ignoredTracked });

describe("lintScopeViolations", () => {
  it("accepts the root .oxlintrc.json alone", () => {
    expect(check([".oxlintrc.json", "apps/shell/src/main.tsx", "docs/oxlintrc.md"])).toEqual([]);
  });

  it("rejects nested Oxlint configs in every form", () => {
    const nested = [
      "apps/shell/.oxlintrc.json",
      "packages/contracts/src/.oxlintrc.jsonc",
      "apps/gateway/oxlint.config.ts",
      "oxlint.config.mjs",
    ];
    const violations = check([".oxlintrc.json", ...nested]);
    expect(violations).toHaveLength(nested.length);
    for (const [i, file] of nested.entries())
      expect(violations[i]).toMatch(`${file}: lint configuration`);
  });

  it("rejects .eslintignore anywhere, the root included", () => {
    expect(check([".eslintignore", "apps/shell/.eslintignore"])).toHaveLength(2);
  });

  it("rejects tracked files that an ignore rule matches", () => {
    expect(check(["apps/shell/src/a.ts"], ["apps/shell/src/a.ts"])).toEqual([
      expect.stringMatching(/^apps\/shell\/src\/a\.ts: tracked but matched by an ignore rule/),
    ]);
  });
});
