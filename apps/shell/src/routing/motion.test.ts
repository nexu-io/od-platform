// @vitest-environment happy-dom
import migration from "../../../../registry/migration.json" with { type: "json" };
import { matchRoutes } from "react-router";
import { expect, it, vi } from "vitest";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { parsePublicRegistry, readInlineRegistry } from "../registry.ts";
import { remoteLoader } from "../products/remote-loader.ts";
import { createShell } from "../shell.ts";
import { shellRoutes } from "../ui/routes.tsx";
import { autoLoadIframes, stubLocation } from "../session/session-browser.fixture.ts";
import { installHistoryCoordinator } from "./history.ts";
import { motionExit } from "./motion.ts";

const mount = {
  ...motionMount,
  serviceBase: motionMount.servicePrefix,
  exitOrigin: location.origin,
};
const products = [{ name: "game" }, { name: "motion" }];
const data = { products, home: "/motion/explore", ...mount };
const editor = "/motion/editor/42?clip=1#scene";

it("keeps the default registry and rejects partial or foreign mount configuration", () => {
  expect(parsePublicRegistry({ products, home: data.home })).toEqual({ products, home: data.home });
  expect(parsePublicRegistry({ ...data, exitOrigin: "https://other.test" })).toBeUndefined();
  expect(parsePublicRegistry({ ...data, servicePrefix: "/auth" })).toBeUndefined();
});

function boot() {
  const node = document.createElement("script");
  node.id = "od-public-registry";
  node.type = "application/json";
  node.textContent = JSON.stringify(data);
  document.head.append(node);
  const registry = readInlineRegistry(document);
  node.remove();
  if (!registry) throw new Error("missing registry");
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry,
    loaders: [],
    history,
    languages: ["en"],
    ask: () => true,
    setDocumentTitle() {},
    defaultTitle: "Test",
  });
  return {
    shell,
    close() {
      shell.session.dispose();
      history.dispose();
    },
  };
}

it("registers only the Motion basename on startup and refresh", () => {
  stubLocation(editor);
  for (let i = 0; i < 2; i++) {
    const { shell, close } = boot();
    try {
      expect(shell.home).toBe("/motion");
      expect(shell.products.map((product) => product.name)).toEqual(["motion"]);
      expect(shell.mount?.serviceBase).toBe("/motion/_svc");
      expect(shell.links.pricing).toBe("/settings/subscription");
      const routes = shellRoutes(shell, true);
      for (const path of ["/", "/settings", "/game", ...migration.prefixes, "/Motion"]) {
        expect(matchRoutes(routes, path)).toBeNull();
        expect(shell.redirect(new URL(path, location.origin))).toBeNull();
      }
      for (const path of ["/motion", editor]) {
        expect(matchRoutes(routes, path)?.at(-1)?.route.path).toBe("/motion/*");
        expect(motionExit(mount, path, editor)).toBeUndefined();
      }
    } finally {
      close();
    }
  }
});

it.each([
  ["/motion/explore/community", "/explore/community"],
  ["/motion/studios/game/play/43", "/studios/game/play/43"],
  ["/motion/settings/account", "/settings/account"],
  ["/motion/community", "/explore/community"],
])("replaces the old alias %s once and gives it a non-redirecting return path", (from, to) => {
  const here = from + "?tab=new#top";
  const url = new URL(motionExit(mount, here, here)!);
  expect(url.pathname).toBe(to);
  expect(url.searchParams.get("tab")).toBe("new");
  expect(url.hash).toBe("#top");
  expect(url.searchParams.get("returnTo")).toBe("/motion");
  expect(motionExit(mount, "/motion/explorer", editor)).toBeUndefined();
});

it("returns to the original page without nesting return addresses or following foreign hosts", () => {
  const back = (path: string) =>
    new URL(motionExit(mount, "/", "/motion?returnTo=" + encodeURIComponent(path))!);
  expect(back("/explore?q=1#tab").href).toBe(
    location.origin + "/explore?q=1&returnTo=%2Fmotion#tab",
  );
  for (const path of ["//other.test", "https://other.test", "/\\other.test", "/motion/explore"]) {
    expect(back(path).href).toBe(location.origin + "/?returnTo=%2Fmotion");
  }
  expect(new URL(motionExit(mount, "/settings", editor)!).searchParams.get("returnTo")).toBe(
    editor,
  );
});

it("loads only styles from the mounted release directory", () => {
  const version = "a".repeat(64);
  const source = (prefix: string) => {
    const doc = {
      getElementById: () => ({
        textContent: JSON.stringify({
          version,
          styles: [prefix + "/__od/motion/" + version + "/main.css"],
        }),
      }),
      defaultView: { HTMLScriptElement: { supports: () => true } },
    } as unknown as Document;
    return remoteLoader(doc, mount.shellAssetPrefix).sourceFor({ name: "motion" });
  };
  expect(source(mount.shellAssetPrefix)?.version).toBe(version);
  expect(source("")).toBeUndefined();
});

it("tries silent login before interactive login and uses the mounted logout endpoint", async () => {
  const { assigned } = stubLocation(editor);
  const frames = autoLoadIframes();
  const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", send);
  const { shell, close } = boot();
  try {
    const account = await shell.session.getAccount();
    expect(account.state).toBe("signed-out");
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "/motion/_svc/motion-api/account/summary",
      "/motion/_svc/motion-api/account/summary?refresh=true",
    ]);
    expect(frames).toHaveLength(1);
    const silent = new URL(frames[0]!);
    expect(silent.pathname).toBe("/motion/_svc/auth/login");
    expect(silent.searchParams.get("prompt")).toBe("none");
    expect(silent.searchParams.get("returnTo")).toBe("/motion/_svc/auth/silent-complete");
    expect(assigned).toEqual([]);
    shell.session.requestSignIn();
    const login = new URL(assigned[0]!, location.origin);
    expect(login.pathname).toBe(silent.pathname);
    expect(login.searchParams.get("returnTo")).toBe(editor);
    await shell.session.signOut();
    expect(send).toHaveBeenCalledWith(
      "/motion/_shell/logout",
      expect.objectContaining({ method: "POST" }),
    );
  } finally {
    close();
  }
});
