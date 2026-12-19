import { expect, it } from "vitest";
import { studioCoverPath } from "./studio-game-cover.ts";

const base = "/studio/_api/site/motion-api/games/";

it.each([
  "gold-miner",
  "fire-water-duo",
  "plants-vs-zombies",
  "fruit-slash-frenzy",
  "dream-kitchen-chef",
  "big-hero-squad",
  "new-42-game",
])("maps the Explore cover for %s to its mounted Game path", (slug) => {
  const suffix = slug + "/play/cover.webp";
  for (const method of ["GET", "HEAD"])
    expect(studioCoverPath(base + suffix, method)).toBe("/api/game/games/" + suffix);
});

it.each(["webp", "png", "jpg", "jpeg", "gif", "avif"])("accepts cover.%s", (ext) => {
  const suffix = "game2/play/cover." + ext;
  expect(studioCoverPath(base + suffix, "GET")).toBe("/api/game/games/" + suffix);
});

it.each(["", "-demo", "demo-", "a--b", "A", "a_b", "a.b", "a/b", "%61", "a%5Cb"])(
  "rejects a noncanonical slug %j",
  (slug) => {
    expect(studioCoverPath(base + slug + "/play/cover.webp", "GET")).toBeUndefined();
  },
);
