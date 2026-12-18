// @vitest-environment happy-dom
import { afterEach, expect, expectTypeOf, it, vi } from "vitest";
import {
  studioGame,
  studioHref,
  studioMotion,
  studioOrigin,
  studioSettings,
  studioLegacyTestOrigin,
} from "../../../../registry/studio.ts";
import type { Frame } from "../ui/Frame.tsx";
import { loadRegistry, readInlineRegistry, parsePublicRegistry } from "../registry.ts";
import { authorizationReturn, motionReturn } from "../session/mounted-session.ts";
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
      links: {
        editor: app === studioGame ? "/studio/editor/project" : "/studio/motion/editor/project",
        game: "/studio/game/play/key",
      },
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

const preview = "https://pr-659.open-design-landing-staging.pages.dev";
it.each([studioGame, studioMotion])(
  "keeps $studio bound to the registered Test document on remote fallback",
  async (app) => {
    const settings = studioSettings(app.studio, preview);
    const data = {
      ...settings,
      products: [{ name: app.studio }],
      ...(app === studioGame && { ogsdGame: true, pairedGame: false }),
    };
    vi.stubGlobal("location", new URL(app.home, preview));
    for (const invalid of [
      { testOverlay: undefined },
      { testOverlay: false },
      { exitOrigin: studioOrigin },
      { exitOrigin: studioLegacyTestOrigin },
      { products: [{ name: app === studioGame ? "motion" : "game" }] },
    ])
      expect(parsePublicRegistry({ ...data, ...invalid })).toBeUndefined();
    expect(parsePublicRegistry(data)?.studio).toBe(app.studio);
    try {
      const loaded = await loadRegistry(async () => Response.json(data));
      const raw = document.querySelector("#od-public-registry")?.textContent;
      expect(JSON.parse(raw ?? "null")).toMatchObject(settings);
      expect(readInlineRegistry(document)).toEqual(loaded);
      expect(loaded?.mount).toEqual(app === studioMotion ? settings : undefined);
      expect(loaded).toMatchObject({ exitOrigin: preview, testOverlay: true });
    } finally {
      document.querySelector("#od-public-registry")?.remove();
    }
    const outside = preview.replace("659", "660");
    vi.stubGlobal("location", new URL(app.home, outside));
    expect(parsePublicRegistry({ ...data, exitOrigin: outside })).toBeUndefined();
    vi.stubGlobal("location", new URL(app.home, studioLegacyTestOrigin));
    expect(parsePublicRegistry({ ...data, exitOrigin: studioLegacyTestOrigin })?.studio).toBe(
      app.studio,
    );
    for (const suffix of ["_svc", "_Shell/assets", "_API/action"]) {
      vi.stubGlobal("location", new URL(app.home + suffix, studioLegacyTestOrigin));
      expect(parsePublicRegistry({ ...data, exitOrigin: studioLegacyTestOrigin })).toBeUndefined();
    }
  },
);

it("ignores Studio OAuth return parameters and rejects reserved Motion login paths", () => {
  const params = new URLSearchParams({
    authorizeReturnTo: studioMotion.serviceBase + "/oauth/authorize?client_id=demo",
  });
  expect(authorizationReturn(studioMotion, params.toString())).toBeUndefined();
  for (const suffix of ["_svc", "_shell/file", "_Api/something"])
    expect(motionReturn(studioMotion.home + suffix, studioMotion)).toBe(studioMotion.mountBase);
  expect(motionReturn(studioMotion.home + "_apiary", studioMotion)).toBe(
    studioMotion.home + "_apiary",
  );
});

it("keeps the shell frame parameterless", () => {
  expectTypeOf<typeof Frame>().parameters.toEqualTypeOf<[]>();
});

it.each([studioGame, studioMotion])(
  "rejects encoded reserved $studio documents, registry fallback and returns",
  async (app) => {
    vi.useFakeTimers();
    const data = {
      ...app,
      products: [{ name: app.studio }],
      ...(app === studioGame && { ogsdGame: true, pairedGame: false }),
    };
    const node = document.createElement("script");
    node.id = "od-public-registry";
    node.type = "application/json";
    node.textContent = JSON.stringify(data);
    document.head.append(node);
    try {
      for (const suffix of [
        "%5Fapi/x",
        "_s%68ell/x",
        "%5Fsvc/x",
        "%255Fapi",
        "bad%2fpath",
        "bad%5cpath",
        "%zz",
        "%E0%A4",
      ]) {
        const path = app.home + suffix;
        vi.stubGlobal("location", new URL(path, studioOrigin));
        expect(readInlineRegistry(document)).toBeUndefined();
        const fallback = loadRegistry(async () => Response.json(data));
        await vi.advanceTimersByTimeAsync(501);
        expect(await fallback).toBeUndefined();
        expect(motionReturn(path, app)).toBe(app === studioGame ? app.home : app.mountBase);
      }
      const path = app.home + "%5fapiary/%E5%89%AA%E8%BE%91";
      vi.stubGlobal("location", new URL(path, studioOrigin));
      expect(readInlineRegistry(document)?.studio).toBe(app.studio);
      expect(motionReturn(path, app)).toBe(path);
    } finally {
      document.querySelector("#od-public-registry")?.remove();
      vi.useRealTimers();
    }
  },
);
