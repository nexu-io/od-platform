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

it.each(["music", "speech", "sfx", "voice-clone", "voice-changer", "dubbing", "stems"])(
  "keeps the Audio tab %s on a mounted route",
  (tab) => {
    const current = new URL(
      "https://local.invalid/studio/motion/audio/" + tab + "?model=sound&draft=local",
    );
    expect(sidebarTarget("audio", "/studio/audio/music", "drawer", current)).toBe(
      "/studio/audio/" + tab + "?model=sound",
    );
  },
);

import { appsHref, appsPages, isAppsExit } from "../../../../registry/local-sidebar.ts";
import { scenes } from "../../../../registry/sidebar-media.ts";

it("accepts exactly the media scene exits and strips local model IDs", () => {
  for (const key of ["image", "video", "audio"] as const) {
    for (const scene of scenes[key]) {
      const path = (key === "audio" ? "/audio/" : "/create/") + scene;
      const current = new URL("https://local.invalid/design" + path + "?model=internal/id");
      for (const layout of ["desktop", "drawer"] as const) {
        const target = sidebarTarget(key, appsHref(appsPages[key]!), layout, current);
        expect(target).toBe(
          appsHref(path + (key !== "audio" && layout === "desktop" ? "?entry=workspace" : "")),
        );
        expect(isAppsExit(target)).toBe(true);
      }
    }
  }
  const local = new URL("https://local.invalid/design/create/image-edit?model=nano-banana-3-lite");
  const target = sidebarTarget("image", appsHref(appsPages.image!), "desktop", local);
  expect(target).toBe(appsHref("/create/image-edit?entry=workspace&model=nano-banana-3-lite"));
  expect(isAppsExit(target)).toBe(true);
});
it.each([
  "/create/unknown",
  "/audio/music?entry=workspace",
  "/create/image-edit?model=private",
  "/create/image-edit?entry=workspace&entry=workspace",
  "/create/image-edit?returnTo=private",
  "/explore#draft",
  "/agent?mode=game",
  "/agent?mode=design&scene=private",
  "/agent?mode=design&scene=prototype&draft=one",
  "/agent?mode=motion&user=one",
  "/assets?model=nano-banana-3-lite",
  "/create/../agent",
  "/audio/sfx?model=nano-banana-3-lite",
  "/audio/voice-changer/extra",
])("denies an unlisted Apps exit %s", (path) => {
  expect(isAppsExit(appsHref(path))).toBe(false);
});

it.each([
  ["designStudio", "design&scene=prototype"],
  ["motionStudio", "motion"],
] as const)("allows the public %s fallback without local route data", (key, mode) => {
  const target = sidebarTarget(
    key,
    appsHref(appsPages[key]!),
    "desktop",
    new URL("http://localhost/design?draft=private"),
  );
  expect(target).toBe(appsHref("/agent?mode=" + mode));
  expect(isAppsExit(target)).toBe(true);
});
