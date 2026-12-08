import { expect, it } from "vitest";
import { assetPath } from "./asset-path.ts";

it("keeps bundle paths but discards query strings and arbitrary routes", () => {
  const origin = "https://shell.example";
  const releasePath = `/__od/alpha/${"a".repeat(64)}/assets/entry-123.js`;
  expect(assetPath(`${origin}/assets/shell-123.js?private=value#private`, origin)).toBe(
    `${origin}/assets/shell-123.js`,
  );
  expect(assetPath(`${origin}${releasePath}?private=value`, origin)).toBe(
    `${origin}${releasePath}`,
  );
  expect(assetPath(`${origin}/alpha/private.js`, origin)).toBeUndefined();
  expect(assetPath("https://other.example/assets/private.js", origin)).toBeUndefined();
});
