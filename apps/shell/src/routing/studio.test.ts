import { afterEach, expect, it, vi } from "vitest";
import { studioGame, studioHref, studioMotion, studioOrigin } from "../../../../registry/studio.ts";
import { parsePublicRegistry } from "../registry.ts";
import { motionReturn } from "../session/mounted-session.ts";
import { editorProject, motionExit } from "./motion.ts";

afterEach(() => vi.unstubAllGlobals());

it.each([studioGame, studioMotion])(
  "binds the $studio registry to one product and document",
  (app) => {
    const data = {
      ...app,
      products: [{ name: app.studio }],
      ...(app === studioGame && { ogsdGame: true, pairedGame: false }),
      links: { editor: "/editor/project", game: "/studios/game/play/key" },
    };
    vi.stubGlobal("location", new URL(app.home, studioOrigin));
    expect(parsePublicRegistry(data)).toMatchObject({
      home: app.home,
      links: { editor: "/studio/motion/editor/project", game: "/studio/game/play/key" },
      services: app.services,
    });
    for (const invalid of [
      { home: "/" },
      { products: [...data.products, ...data.products] },
      { mountBase: "/studio" },
      { serviceBase: "/wrong-service" },
      { shellAssetPrefix: "/studio-assets" },
      { services: { ...app.services, product: "/wrong-service" } },
      { pairedGame: true },
      { testOverlay: true },
    ])
      expect(parsePublicRegistry({ ...data, ...invalid })).toBeUndefined();
    vi.stubGlobal("location", new URL(app.home, "https://other.example"));
    expect(parsePublicRegistry(data)).toBeUndefined();
    vi.stubGlobal(
      "location",
      new URL(app === studioGame ? studioMotion.home : studioGame.home, studioOrigin),
    );
    expect(parsePublicRegistry(data)).toBeUndefined();
  },
);

it.each([
  ["/", "/studio/"],
  ["/motion", "/studio/motion/"],
  ["/motion/brand-kit/123?a=b#file", "/studio/motion/brand-kit/123?a=b#file"],
  ["/editor/x?tab=1#clip", "/studio/motion/editor/x?tab=1#clip"],
  ["/sound/music", "/studio/motion/sound/music"],
  ["/studios/game", "/studio/game/"],
  ["/game/play/abc", "/studio/game/play/abc"],
  ["/explore", "/studio/explore"],
  ["/studio-assets/game/assets/demo.js", "/studio-assets/game/assets/demo.js"],
  ["https://example.com", "https://example.com"],
])("normalizes %s only once", (path, expected) => {
  expect(studioHref(path)).toBe(expected);
  expect(studioHref(studioHref(path))).toBe(expected);
});

it("returns to the original Game page with one editor deep link", () => {
  const editor = "/studio/motion/editor/key?tab=1#clip";
  expect(editorProject(studioMotion, editor)).toBe("key");
  expect(motionReturn("/motion/editor/key?tab=1#clip", studioMotion)).toBe(editor);
  expect(motionExit(studioMotion, editor, studioMotion.home)).toBeUndefined();
  const go = (back: string) =>
    new URL(
      motionExit(
        studioMotion,
        "/",
        editor.replace("#", "&returnTo=" + encodeURIComponent(back) + "#"),
      )!,
    );
  const url = go("/studios/game/play/abc?view=2#scene");
  expect(url.pathname).toBe("/studio/game/play/abc");
  expect(url.searchParams.get("view")).toBe("2");
  expect(url.hash).toBe("#scene");
  expect(url.searchParams.getAll("returnTo")).toEqual([editor]);
  for (const back of [
    "//example.com",
    "/studio/_api/game/auth/logout",
    "/studio-assets/game/x",
    "/studio/game/%252f",
    editor,
  ])
    expect(go(back).pathname).toBe("/studio/");
  expect(motionReturn("/studio/motion/_svc/auth", studioMotion)).toBe(studioMotion.mountBase);
});
