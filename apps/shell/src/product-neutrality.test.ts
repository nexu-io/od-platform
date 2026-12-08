import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("keeps product-specific migration names and event tables outside shell code", () => {
  const root = fileURLToPath(new URL(".", import.meta.url));
  const violations = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(
      (file) =>
        file.isFile() &&
        /\.(?:tsx?|css)$/u.test(file.name) &&
        !/\.(?:test|fixture)\./u.test(file.name),
    )
    .flatMap((file) => {
      const path = join(file.parentPath, file.name);
      const text = readFileSync(path, "utf8");
      return /openmotion_|bf_|black_friday|--motion-|homeDraftSnapshot|auth\.home-draft|auth\.studio-drafts|motion-studio\.jsonl/u.test(
        text,
      )
        ? [path]
        : [];
    });
  expect(violations).toEqual([]);
});
