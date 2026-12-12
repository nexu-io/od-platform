import { expect, it } from "vitest";
import { assetPath } from "./asset-path.ts";

const origin = "https://shell.example";
const version = "a".repeat(64);

it.each([
  "/assets/shell-123.js",
  `/__od/motion/${version}/assets/entry-123.js`,
  `/__od/releases/game/${version}/chunks/entry-123.mjs`,
])("keeps the bundle path %s without query or fragment", (path) => {
  expect(assetPath(`${origin}${path}?private=value#private`, origin)).toBe(`${origin}${path}`);
});

it.each([
  "/alpha/private.js",
  "/assets/private/user.js",
  "https://other.example/assets/private.js",
  `/__od/game/${version}/private.js`,
  `/__od/releases/motion/${version}/private.js`,
  "/__od/releases/game/unknown/private.js",
  `/__od/releases/game/${version}/entry.js.map`,
])("discards non-bundle frame %s", (path) => {
  expect(assetPath(path, origin)).toBeUndefined();
});
