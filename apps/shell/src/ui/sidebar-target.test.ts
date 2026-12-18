import { expect, it } from "vitest";
import { sidebarTarget, showUpgrade } from "./sidebar-target.ts";

it.each([
  ["ultra", "year", false],
  ["ultra", undefined, false],
  ["ultra", "month", true],
  ["ultra-yearly", undefined, false],
  ["pro", "year", true],
] as const)("checks the upgrade audience for %s %s", (plan, interval, show) => {
  expect(showUpgrade(plan, interval)).toBe(show);
});
it("preserves matching media scenes and models without carrying arbitrary parameters", () => {
  const here = new URL(
    "https://local.invalid/create/image-edit?model=provider/model&returnTo=evil",
  );
  expect(sidebarTarget("image", "/create/text-to-image", "desktop", here)).toBe(
    "/create/image-edit?entry=workspace&model=provider%2Fmodel",
  );
  expect(sidebarTarget("video", "/create/text-to-video", "drawer", here)).toBe(
    "/create/text-to-video",
  );
  expect(
    sidebarTarget(
      "audio",
      "/audio/music",
      "drawer",
      new URL("https://local.invalid/audio/speech?model=sample"),
    ),
  ).toBe("/audio/speech?model=sample");
});
