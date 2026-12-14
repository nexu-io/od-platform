import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { STARTUP_ASSET } from "../../../registry/document-startup.ts";
import { createGateway } from "./app.ts";
import type { GatewayRegistry } from "./registry.ts";

const registry: GatewayRegistry = {
  products: [
    { name: "motion", serviceUrl: "http://motion.example" },
    { name: "other", serviceUrl: "http://other.example" },
    { name: "game" },
  ],
};
const page = "<!doctype html><title>Shell</title>";
const accept = { accept: "text/html" };
const outsideBody = "outside shell fixture";

describe("gateway shell", () => {
  let tempDir: string;
  let shellDir: string;

  it("keeps rejected Game catalogue reads out of the shell", async () => {
    const catalogueApp = createGateway({
      shellDir,
      registry: {
        products: [{ name: "game", serviceUrl: "https://game.example" }],
        gameCatalogueOwner: "game",
      },
    });
    for (const [method, path] of [
      ["GET", "/cloud-api/games/billing"],
      ["HEAD", "/cloud-api/games"],
    ] as const) {
      const response = await catalogueApp.request(path, { method, headers: accept });
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).not.toContain("text/html");
    }
  });

  it("omits invalid startup markup from a built shell document", async () => {
    const startupDir = join(tempDir, "startup-shell");
    await mkdir(startupDir);
    await writeFile(
      join(startupDir, "index.html"),
      '<!doctype html><head><title>Shell</title></head><body><div id="root"></div></body>',
    );
    const app = createGateway({ registry, shellDir: startupDir });
    for (const loading of [
      { version: "1", html: "<div></div></div>", css: "" },
      { version: "1", html: "<div></div>", css: "</STYLE>" },
    ]) {
      await writeFile(
        join(startupDir, STARTUP_ASSET),
        JSON.stringify({ motion: { loading, preload: [] } }),
      );
      const response = await app.request("/motion/explore", { headers: accept });
      expect(response.status).toBe(200);
      const document = await response.text();
      expect(document).toContain('id="od-public-registry"');
      expect(document).toContain('<div id="root"></div>');
      expect(document).not.toContain("data-od-startup-style");
    }
  });

  it("binds the early locale default to the registry of the same document", async () => {
    const startupDir = join(tempDir, "locale-shell");
    await mkdir(startupDir);
    await writeFile(
      join(startupDir, "index.html"),
      '<!doctype html><html><head><script id="od-initial-theme"></script></head><body><div id="root"></div></body></html>',
    );
    const app = createGateway({
      registry: { ...registry, defaultLocale: "ja" },
      shellDir: startupDir,
    });
    for (const path of ["/", "/settings", "/nonexistent"]) {
      const document = await (await app.request(path)).text();
      expect(document).toContain('<html data-od-default-locale="ja">');
      expect(document).toContain('"defaultLocale":"ja"');
    }
  });

  it("checks local assets before looking up a missing hashed asset", async () => {
    const assetArchive = vi.fn<(request: Request, path: string) => Promise<Response>>(
      async () => new Response("archived script"),
    );
    const app = createGateway({ registry, shellDir, assetArchive });
    expect(await (await app.request("/assets/app-aB2_cD3-.js")).text()).toBe("fixture script");
    for (const path of [
      "/assets/unhashed.js",
      "/assets/other%2Fasset-12345678.js",
      "/assets/external-12345678.js",
    ]) {
      const result = await app.request(path);
      expect(result.status).toBe(404);
      expect(result.headers.get("cache-control")).toBe("no-store");
    }
    expect(assetArchive).not.toHaveBeenCalled();
    expect(await (await app.request("/assets/archived-A1234567.js")).text()).toBe(
      "archived script",
    );
    expect(assetArchive).toHaveBeenCalledExactlyOnceWith(
      expect.any(Request),
      "/assets/archived-A1234567.js",
    );
  });

  it("marks the registry and rendered HTML with the same image digest", async () => {
    const startupDir = join(tempDir, "release-shell");
    await mkdir(startupDir);
    await writeFile(
      join(startupDir, "index.html"),
      '<!doctype html><head><title>Shell</title></head><body><div id="root"></div></body>',
    );
    const releaseId = `sha256:${"a".repeat(64)}`;
    const app = createGateway({ registry, shellDir: startupDir, releaseId });
    const response = await app.request("/");
    expect(response.headers.get("x-od-release")).toBe(releaseId);
    expect(await response.text()).toContain(`<meta name="od-release" content="${releaseId}">`);
    expect((await app.request("/__od/registry")).headers.get("x-od-release")).toBe(releaseId);

    const fallback = createGateway({ registry, shellDir, releaseId });
    const minimal = await fallback.request("/");
    expect(await minimal.text()).toBe(
      `<!doctype html><meta name="od-release" content="${releaseId}"><title>Shell</title>`,
    );
  });

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "od-shell-"));
    shellDir = join(tempDir, "shell");
    const outsideDir = join(tempDir, "shell-outside");
    const outsideFile = join(outsideDir, "external.txt");
    for (const [path, body] of Object.entries({
      "index.html": page,
      "assets/app-aB2_cD3-.js": "fixture script",
      "assets/icon.svg": "<svg/>",
      "assets/help.html": "<!doctype html><title>Help</title>",
      "example-design/existing.html": "<!doctype html><title>Existing product file</title>",
      "favicon.svg": "static collision",
      ".vite/manifest.json": "{}",
      "assets/.internal.json": "{}",
      "api/other/projects": "static collision",
      "__od/registry": "static collision",
      "__OD/hidden": "static collision",
      "mcp/index.html": "static collision",
      "MCP/collision.txt": "static collision",
      HEALTHZ: "static collision",
      readyz: "static collision",
      "install.md/extra": "static collision",
    })) {
      const file = join(shellDir, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, body);
    }
    await mkdir(outsideDir);
    await writeFile(outsideFile, outsideBody);
    await mkdir(join(shellDir, "nested"));
    await mkdir(join(tempDir, "linked-index"));
    await symlink(outsideFile, join(shellDir, "external.txt"));
    await symlink(outsideFile, join(shellDir, "assets/external-12345678.js"));
    await symlink(outsideFile, join(shellDir, "example-design/external.html"));
    await symlink(outsideDir, join(shellDir, "external-dir"));
    await symlink(outsideFile, join(shellDir, "nested/index.html"));
    await symlink(outsideFile, join(tempDir, "linked-index/index.html"));
    await symlink(join(shellDir, "assets/icon.svg"), join(shellDir, "alias.svg"));
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function gateway() {
    return createGateway({
      registry,
      shellDir,
      fetch: async (request) => new Response(request.url, { status: 401 }),
    });
  }

  it.each([
    ["/api/other/projects", "http://other.example/api/other/projects"],
    ["/api/integration", "http://motion.example/api/integration"],
    ["/motion-api/projects", "http://motion.example/motion-api/projects"],
    ["/mcp", "http://motion.example/mcp"],
    ["/oauth/authorize", "http://motion.example/oauth/authorize"],
    [
      "/.well-known/oauth-protected-resource/mcp",
      "http://motion.example/.well-known/oauth-protected-resource/mcp",
    ],
    ["/auth/callback", "http://motion.example/auth/callback"],
    ["/install.md", "http://motion.example/install.md"],
    ["/connect/config", "http://motion.example/connect/config"],
    ["/mcp-ui/example.html", "http://motion.example/mcp-ui/example.html"],
    [
      "/design-system/fonts/example.woff2",
      "http://motion.example/design-system/fonts/example.woff2",
    ],
    ["/editor-assets/entry.js", "http://motion.example/editor-assets/entry.js"],
    [
      "/editor-assets/openmotion-edit-0123456789abcdef.cjs",
      "http://motion.example/editor-assets/openmotion-edit-0123456789abcdef.cjs",
    ],
    ["/guide-assets/viewer.js", "http://motion.example/guide-assets/viewer.js"],
    ["/web/inline-video.js", "http://motion.example/web/inline-video.js"],
    ["/web/inline-video.css", "http://motion.example/web/inline-video.css"],
    ["/design-system/brand/favicon.svg", "http://motion.example/design-system/brand/favicon.svg"],
    [
      "/design-system/brand/favicon-32.png",
      "http://motion.example/design-system/brand/favicon-32.png",
    ],
    [
      "/design-system/brand/apple-touch-icon.png",
      "http://motion.example/design-system/brand/apple-touch-icon.png",
    ],
    ["/guide-assets/viewer.css", "http://motion.example/guide-assets/viewer.css"],
    ["/web/catalog/covers.json", "http://motion.example/web/catalog/covers.json"],
    ["/web/inline-video.html", "http://motion.example/web/inline-video.html"],
    ["/icons/timeline/audio.svg", "http://motion.example/icons/timeline/audio.svg"],
    ["/preview-browser-export.js", "http://motion.example/preview-browser-export.js"],
    ["/favicon.svg", "http://motion.example/favicon.svg"],
    ["/__hyperframes_config", "http://motion.example/__hyperframes_config"],
  ])(
    "keeps the upstream response for %s ahead of static files and HTML fallback",
    async (path, upstream) => {
      const response = await gateway().request(path, { headers: accept });
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(upstream);
    },
  );

  it.each([
    ["/.well-known", "text/html; charset=utf-8"],
    ["/.well-known/missing", "application/json"],
  ])("preserves the upstream 404 and content type for %s", async (path, contentType) => {
    const app = createGateway({
      registry,
      shellDir,
      fetch: async (request) =>
        new Response(new URL(request.url).pathname, {
          status: 404,
          headers: { "Content-Type": contentType },
        }),
    });
    const response = await app.request(path, { headers: accept });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe(contentType);
    expect(await response.text()).toBe(path);
  });

  it.each([
    ["/healthz", { ok: true }],
    ["/readyz", { ok: true }],
    ["/__od/registry", { products: [{ name: "motion" }, { name: "other" }] }],
  ])("serves gateway JSON at %s ahead of static files", async (path, body) => {
    const response = await gateway().request(path, { headers: accept });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
  });

  it("preserves a disabled product's 404 JSON", async () => {
    const response = await gateway().request("/api/game/projects", { headers: accept });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "product_disabled", product: "game" });
  });

  it("returns JSON 404 for an unknown API segment on HTML navigation", async () => {
    const response = await gateway().request("/api/unregistered", { headers: accept });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "product_disabled", product: "unregistered" });
  });

  it.each([
    "/HEALTHZ",
    "/READYZ",
    "/__OD/registry",
    "/__OD/hidden",
    "/.WELL-KNOWN/oauth-authorization-server",
    "/ASSETS/missing-12345678.js",
    "/API/motion/projects",
    "/MOTION-API/projects",
    "/MCP",
    "/MCP/collision.txt",
    "/OAUTH/authorize",
    "/AUTH/callback",
    "/CONNECT/config",
    "/MCP-UI/example.html",
    "/install.md/",
    "/install.md/extra",
    "/DESIGN-SYSTEM/fonts/example.woff2",
    "/EDITOR-ASSETS/entry.js",
    "/GUIDE-ASSETS/viewer.css",
    "/WEB/catalog/covers.json",
    "/ICONS/timeline/audio.svg",
    "/favicon.svg/",
    "/favicon.svg/extra",
    "/FAVICON.SVG",
    "/__hyperframes_config/",
    "/__hyperframes_config/extra",
    "/preview-browser-export.js/extra",
  ])("keeps an unmatched gateway or asset path %s out of the shell", async (path) => {
    const response = await gateway().request(path, { headers: accept });
    expect.soft(response.status).toBe(404);
    const body = await response.text();
    expect(body).not.toContain(page);
    expect(body).not.toContain("static collision");
  });

  it.each([
    "/studios/game",
    "/studios/game/arcade/level",
    "/game",
    "/game/level",
    "/web/inline-video.html",
    "/mcp-ui/example.html",
  ])("does not revalidate a prior release's proxied document at %s", async (path) => {
    const etag = '"same-body"';
    const modified = "Sat, 12 Dec 2026 10:00:00 GMT";
    const replica = (releaseId: string) =>
      createGateway({
        registry,
        shellDir,
        releaseId,
        fetch: async ({ headers }) => {
          const cached =
            headers.get("if-none-match") === etag || headers.get("if-modified-since") === modified;
          return new Response(cached ? null : "Motion", {
            status: cached ? 304 : 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-cache",
              "last-modified": modified,
              etag,
              vary: "Accept-Encoding",
            },
          });
        },
      });
    const old = await replica("old").request(path, { headers: { accept: "*/*" } });
    expect(old.headers.get("x-od-release")).toBe("old");
    expect(await old.text()).toBe("Motion");
    const current = replica("current");
    for (const [validator, value] of [
      ["if-none-match", etag],
      ["if-modified-since", modified],
    ] as const) {
      for (const method of ["GET", "HEAD"]) {
        const result = await current.request(path, {
          method,
          headers: { accept: "*/*", [validator]: value },
        });
        expect(result.status).toBe(200);
        expect(result.headers.get("x-od-release")).toBe("current");
        expect(result.headers.get("cache-control")).toBe("private, no-store");
        expect(result.headers.has("etag")).toBe(false);
        expect(result.headers.has("last-modified")).toBe(false);
        expect(await result.text()).toBe(method === "GET" ? "Motion" : "");
        expect(result.headers.get("vary")).toBe(
          path.startsWith("/studios/") ? "Accept-Encoding, Accept" : "Accept-Encoding",
        );
      }
    }
  });

  it("serves release-marked studio navigations despite upstream validators", async () => {
    const app = createGateway({ registry, shellDir, releaseId: "current" });
    const html = await app.request("/studios/game", {
      headers: { ...accept, "if-none-match": '"same-body"' },
    });
    expect(html.headers.get("vary")).toBe("Accept");
    expect(await html.text()).toContain('<meta name="od-release" content="current">');
  });

  it("rejects an unsolicited document 304 without revalidating a cached release", async () => {
    const app = createGateway({
      registry,
      shellDir,
      releaseId: "current",
      fetch: async () => new Response(null, { status: 304 }),
    });
    const result = await app.request("/studios/game");
    expect(result.status).toBe(502);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(result.headers.get("vary")).toBe("Accept");
  });

  it.each([
    "/api/motion/projects",
    "/motion-api/export.html",
    "/editor-assets/app.js",
    "/web/inline-video.js",
    "/mcp-ui/app.css",
  ])("retains upstream validators outside document proxies at %s", async (path) => {
    const app = createGateway({
      registry,
      shellDir,
      releaseId: "current",
      fetch: async ({ headers }) =>
        new Response(null, {
          status: headers.has("if-none-match") && headers.has("if-modified-since") ? 304 : 200,
          headers: { etag: '"asset"', "cache-control": "no-cache" },
        }),
    });
    const result = await app.request(path, {
      headers: {
        "if-none-match": '"asset"',
        "if-modified-since": "Sat, 12 Dec 2026 10:00:00 GMT",
      },
    });
    expect(result.status).toBe(304);
    expect(result.headers.get("etag")).toBe('"asset"');
    expect(result.headers.get("cache-control")).toBe("no-cache");
  });

  it("preloads only the resolved owner of the Game page or retained bookmark", async () => {
    const root = await mkdtemp(join(tempDir, "game-startup-"));
    await writeFile(join(root, "index.html"), '<head></head><body><div id="root"></div></body>');
    const names = ["motion", "game"];
    await writeFile(
      join(root, STARTUP_ASSET),
      JSON.stringify(
        Object.fromEntries(names.map((name) => [name, { preload: ["/assets/" + name + ".js"] }])),
      ),
    );
    const app = createGateway({
      registry: {
        products: names.map((name) => ({ name, serviceUrl: "http://" + name + ".example" })),
      },
      shellDir: root,
    });
    for (const [path, owner] of [
      ["/studios/game", "game"],
      ["/game/app", "game"],
      ["/?page=game&id=p", "game"],
      ["/studios/game/shorts", "motion"],
      ["/studios/game/old-id", "motion"],
    ] as const) {
      const html = await (await app.request(path, { headers: accept })).text();
      expect(html.match(/\/assets\/\w+\.js/gu)).toEqual(["/assets/" + owner + ".js"]);
    }
  });

  it("separates Game document aliases from Motion machine reads across both methods", async () => {
    const products = [
      { name: "motion", serviceUrl: "http://motion.example" },
      { name: "game", serviceUrl: "http://game.example" },
    ];
    const fetch = vi.fn<() => Promise<Response>>(
      async () => new Response("upstream", { headers: { "Content-Type": "application/json" } }),
    );
    const combined = createGateway({ registry: { products }, shellDir, fetch });
    for (const path of [
      "/studios/game",
      "/game",
      "/game/editor",
      "/studios/game/editor",
      "/studios/game/play/saved",
      "/game/app/editor/id",
      "/studios/game/app/editor/id",
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await combined.request(path, { method, headers: accept });
        expect(res.status).toBe(200);
        expect(res.headers.get("Content-Type")).toContain("text/html");
        expect(await res.text()).toBe(method === "HEAD" ? "" : page);
        expect(res.headers.get("Vary")?.includes("Accept") ?? false).toBe(
          !path.startsWith("/game/app"),
        );
      }
      expect((await combined.request(path, { method: "POST", headers: accept })).status).toBe(404);
    }
    for (const path of [
      "/studios/game/missing.js",
      "/studios/game//editor",
      "/studios/game/play%2Fid",
      "/game/app/missing.css",
    ])
      expect((await combined.request(path, { headers: accept })).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    for (const type of ["*/*", "application/json", "text/html;q=0"]) {
      for (const method of ["GET", "HEAD"]) {
        const machine = await combined.request("/studios/game", {
          method,
          headers: { accept: type },
        });
        expect(machine.headers.get("Content-Type")).toContain("application/json");
        expect(machine.headers.get("Vary")).toContain("Accept");
        const alias = await combined.request("/game/app", { method, headers: { accept: type } });
        expect(alias.headers.get("Content-Type")).toContain("text/html");
      }
    }
    expect(fetch).toHaveBeenCalledTimes(6);
    const single = createGateway({ registry: { products: products.slice(1) }, shellDir, fetch });
    expect((await single.request("/studios/game", { headers: accept })).status).toBe(200);
    expect((await single.request("/studios/game")).status).toBe(404);
    expect((await single.request("/studios/game/shorts", { headers: accept })).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it("serves the exact Game mount without swallowing legacy Motion redirects", async () => {
    const composed = createGateway({
      registry: {
        products: [
          { name: "motion", serviceUrl: "http://motion.example" },
          { name: "game", serviceUrl: "http://game.example" },
        ],
      },
      shellDir,
      fetch: async () =>
        new Response(null, { status: 301, headers: { location: "/studios/game/old-id" } }),
    });
    const canonical = await composed.request("/game/app/editor/fixture-id", { headers: accept });
    expect(canonical.status).toBe(200);
    expect(await canonical.text()).toBe(page);
    const legacy = await composed.request("/game/old-id", { headers: accept });
    expect(legacy.status).toBe(301);
    expect(legacy.headers.get("location")).toBe("/studios/game/old-id");
    expect((await composed.request("/studios/game/old-id", { headers: accept })).status).toBe(200);
  });

  it.each(["/game?cut=1", "/game/arcade/level?cut=1"])(
    "keeps HTML navigation in the shell after the legacy redirect from %s",
    async (path) => {
      const location = `/studios${path}`;
      const app = createGateway({
        registry,
        shellDir,
        fetch: async (request) => {
          const headers = {
            "content-type": "text/html",
            "cache-control": "public, max-age=300",
            etag: '"old"',
          };
          if (request.headers.has("if-none-match")) return new Response(null, { status: 304 });
          return new URL(request.url).pathname.startsWith("/game")
            ? new Response(null, { status: 301, headers: { ...headers, location } })
            : new Response("Motion standalone page", {
                status: 404,
                headers: { ...headers, vary: "Accept-Encoding" },
              });
        },
      });
      const shortcut = await app.request(path, {
        headers: { ...accept, "if-none-match": '"old"' },
      });
      expect(shortcut.status).toBe(301);
      expect(shortcut.headers.get("cache-control")).toBe("public, max-age=300");
      expect(shortcut.headers.get("etag")).toBe('"old"');
      expect(shortcut.headers.get("location")).toBe(location);

      const response = await app.request(location, { headers: accept });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("vary")).toBe("Accept");
      expect(await response.text()).toBe(page);

      const head = await app.request(location, { method: "HEAD", headers: accept });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");

      const upstream = await app.request(location, { headers: { accept: "text/html;q=0" } });
      expect(upstream.status).toBe(404);
      expect(upstream.headers.get("cache-control")).toBe("private, no-store");
      expect(upstream.headers.has("etag")).toBe(false);
      expect(upstream.headers.get("vary")).toBe("Accept-Encoding, Accept");
      expect(await upstream.text()).toBe("Motion standalone page");
    },
  );

  it.each([
    "/external.txt",
    "/assets/external-12345678.js",
    "/external-dir/external.txt",
    "/nested",
  ])("rejects a static request through an out-of-root link at %s", async (path) => {
    const response = await gateway().request(path, { headers: accept });
    expect.soft(response.status).toBe(404);
    expect.soft(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain(outsideBody);
  });

  it.each(["/", "/motion/explore", "/index.html"])(
    "rejects an out-of-root shell index for %s",
    async (path) => {
      const app = createGateway({ registry, shellDir: join(tempDir, "linked-index") });
      const response = await app.request(path, { headers: accept });
      expect.soft(response.status).toBe(404);
      expect(await response.text()).not.toContain(outsideBody);
    },
  );

  it("serves a link when its target stays inside the shell directory", async () => {
    const response = await gateway().request("/alias.svg");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<svg/>");
  });

  it("rejects dot-prefixed static path segments", async () => {
    const app = gateway();
    expect((await app.request("/.vite/manifest.json")).status).toBe(404);
    expect((await app.request("/.vite/manifest.json", { headers: accept })).status).toBe(404);
    expect((await app.request("/assets/.internal.json")).status).toBe(404);
  });

  it.each([
    ["/", "GET", "*/*"],
    ["/?page=explore&checkout=success&source=pricing", "GET", "text/html"],
    ["/motion/explore", "HEAD", "*/*"],
    ["/settings/appearance", "GET", undefined],
    ["/%73ettings/Account/", "GET", "*/*"],
    ["/settings/old-bookmark", "GET", "text/html"],
    ["/motion/projects/draft?tab=mine", "GET", "application/json"],
    ["/motion/projects/draft", "HEAD", "text/html;q=0, */*"],
    ["/other/deep/link", "GET", "*/*"],
    ["/EDITOR/project_1", "GET", "*/*"],
    ["/models/provider/model", "GET", "text/html"],
    ["/assets", "GET", "text/html"],
    ["/assets/00000000-0000-4000-8000-000000000001?tab=mine", "GET", "*/*"],
    ["/assets/album-1/", "HEAD", "*/*"],
  ])("serves non-cacheable HTML for %s (%s, Accept %s)", async (path, method, header) => {
    const headers = new Headers(header ? { accept: header } : {});
    const response = await gateway().request(path, { method, headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBeNull();
    expect(await response.text()).toBe(method === "HEAD" ? "" : page);
  });

  it.each([
    ["/r2-unknown", "GET", "text/html"],
    ["/share/r2-unknown", "GET", "text/html"],
    ["/sessions/r2-unknown", "GET", "text/html"],
    ["/design-api/r2-unknown", "GET", "text/html"],
    ["/404", "HEAD", "*/*"],
    ["/r2-unknown", "GET", "application/json"],
    ["/motion-extra/explore", "GET", "*/*"],
    ["/%6Dotion/explore", "GET", "text/html"],
    ["/MOTION/explore", "GET", "text/html"],
    ["/settings/account/extra", "GET", "text/html"],
    ["/editor/p_1/extra", "GET", "text/html"],
  ])("serves the 404 document for %s (%s, Accept %s)", async (path, method, header) => {
    const response = await gateway().request(path, { method, headers: { accept: header } });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-length")).toBe(String(page.length));
    expect(await response.text()).toBe(method === "HEAD" ? "" : page);
  });

  it("returns the full 404 document for a range request to an unknown page", async () => {
    const response = await gateway().request("/404", { headers: { range: "bytes=0-9" } });
    expect(response.status).toBe(404);
    expect(response.headers.has("content-range")).toBe(false);
    expect(await response.text()).toBe(page);
  });

  describe("optional shell headers", () => {
    const shellHeaders = {
      preconnectOrigins: ["https://assets.example", "https://preview.example:8443"],
      originAgentCluster: true,
      documentHeaders: {
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Content-Type-Options": "nosniff",
      },
    };

    it.each([
      ["/", "GET"],
      ["/", "HEAD"],
      ["/motion/explore", "GET"],
      ["/motion/explore", "HEAD"],
      ["/index.html", "GET"],
      ["/index.html", "HEAD"],
    ])("adds configured headers to %s (%s)", async (path, method) => {
      const app = createGateway({ registry, shellDir, shellHeaders });
      const response = await app.request(path, { method, headers: accept });
      expect(response.status).toBe(200);
      expect(response.headers.get("link")).toBe(
        '<https://assets.example>; rel="preconnect"; crossorigin, <https://preview.example:8443>; rel="preconnect"; crossorigin',
      );
      expect(response.headers.get("origin-agent-cluster")).toBe("?1");
      expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe(method === "HEAD" ? "" : page);
    });

    it.each([
      ["/assets/app-aB2_cD3-.js", "fixture script", "nosniff"],
      ["/assets/help.html", "<!doctype html><title>Help</title>", null],
      ["/api/other/projects", "upstream HTML", null],
    ] as const)(
      "omits document-specific headers from %s",
      async (path, body, contentTypeOptions) => {
        const app = createGateway({
          registry,
          shellDir,
          shellHeaders,
          fetch: async () =>
            new Response("upstream HTML", { headers: { "Content-Type": "text/html" } }),
        });
        const response = await app.request(path, { headers: accept });
        expect(response.status).toBe(200);
        expect(response.headers.has("link")).toBe(false);
        expect(response.headers.has("origin-agent-cluster")).toBe(false);
        expect(response.headers.has("referrer-policy")).toBe(false);
        expect(response.headers.get("x-content-type-options")).toBe(contentTypeOptions);
        expect(await response.text()).toBe(body);
      },
    );

    it("separates shell document and immutable asset policies at the HTTPS edge", async () => {
      const app = createGateway({
        registry,
        shellDir,
        shellHeaders,
        responseHeaderHosts: new Set(["shell.example"]),
      });
      const document = await app.request("https://shell.example/", { method: "HEAD" });
      expect(document.headers.get("X-Frame-Options")).toBe("DENY");
      expect(document.headers.get("Content-Security-Policy-Report-Only")).toBe(
        "frame-ancestors 'none'",
      );
      expect(document.headers.has("Content-Security-Policy")).toBe(false);
      expect(document.headers.get("Cache-Control")).toBe("private, no-store");
      const asset = await app.request("https://shell.example/assets/app-aB2_cD3-.js");
      expect(asset.headers.get("Strict-Transport-Security")).toBe("max-age=300");
      expect(asset.headers.get("Cache-Control")).toContain("immutable");
      expect(asset.headers.has("Content-Security-Policy-Report-Only")).toBe(false);
      expect(await asset.text()).toBe("fixture script");
    });

    it("omits the headers when the shell middleware has no header settings", async () => {
      const response = await gateway().request("/", { method: "HEAD", headers: accept });
      expect(response.status).toBe(200);
      expect(response.headers.has("link")).toBe(false);
      expect(response.headers.has("origin-agent-cluster")).toBe(false);
      for (const name of Object.keys(shellHeaders.documentHeaders)) {
        expect(response.headers.has(name)).toBe(false);
      }
    });
  });

  it("appends document timing and exposes only coarse Cloudflare dimensions", async () => {
    const app = createGateway({
      registry,
      shellDir,
      shellHeaders: {
        preconnectOrigins: [],
        originAgentCluster: false,
        documentHeaders: {
          "Server-Timing": "existing;dur=2",
        },
      },
    });
    const headers = { "CF-Ray": "1234567890abcdef-sjc", "CF-IPCountry": "us" };
    const document = await app.request("/motion/explore", { headers });
    expect(document.headers.get("Server-Timing")).toMatch(
      /^existing;dur=2, odGateway;dur=\d+\.\d{2}, odColo;desc=SJC, odCountry;desc=US$/,
    );
    const invalid = await app.request("/motion/explore", {
      headers: { "CF-Ray": "local-connect-SJC", "CF-IPCountry": "192.0.2.1" },
    });
    expect(invalid.headers.get("Server-Timing")).toMatch(
      /^existing;dur=2, odGateway;dur=\d+\.\d{2}$/,
    );
    const asset = await app.request("/assets/app-aB2_cD3-.js", { headers });
    expect(asset.headers.has("Server-Timing")).toBe(false);
  });

  it("serves the shell after its configured directory appears", async () => {
    const lateDir = join(tempDir, "late");
    const app = createGateway({ registry, shellDir: lateDir });
    const path = "/motion/explore";
    expect((await app.request(path, { headers: accept })).status).toBe(404);

    await mkdir(lateDir);
    await writeFile(join(lateDir, "index.html"), page);

    const response = await app.request(path, { headers: accept });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(page);
  });

  it.each([
    ["while the old directory exists", false],
    ["after the old directory is removed", true],
  ])("serves the new shell after an atomic link switch %s", async (_description, removeOld) => {
    const releases = await mkdtemp(join(tempDir, "releases-"));
    const blue = join(releases, "blue");
    const green = join(releases, "green");
    const active = join(releases, "active");
    const next = join(releases, "next");
    const bluePage = "<!doctype html><title>Blue</title>";
    const greenPage = "<!doctype html><title>Green</title>";
    await mkdir(blue);
    await mkdir(green);
    await writeFile(join(blue, "index.html"), bluePage);
    await writeFile(join(green, "index.html"), greenPage);
    await symlink(blue, active);
    const app = createGateway({ registry, shellDir: active });
    const path = "/motion/explore";
    const initial = await app.request(path, { headers: accept });
    expect(initial.status).toBe(200);
    expect(await initial.text()).toBe(bluePage);

    await symlink(green, next);
    await rename(next, active);
    if (removeOld) await rm(blue, { recursive: true });

    const response = await app.request(path, { headers: accept });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(greenPage);
  });

  it.each([
    ["/assets/app-aB2_cD3-.js", "GET", "public, max-age=31536000, immutable", "fixture script"],
    ["/assets/app-aB2_cD3-.js", "HEAD", "public, max-age=31536000, immutable", ""],
    ["/assets/icon.svg", "GET", "no-cache", "<svg/>"],
    ["/index.html", "GET", "no-store", page],
  ])("serves %s (%s) with cache policy %s", async (path, method, cache, body) => {
    const response = await gateway().request(path, { method });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(cache);
    expect(await response.text()).toBe(body);
  });

  it.each([
    ["/motion/projects", "POST", "text/html"],
    ["/missing.js", "GET", "*/*"],
    ["/models/seedream-5.5", "GET", "*/*"],
    ["/models/seedream-5.5", "GET", "text/html;q=0"],
    ["/models/seedream-5.5", "HEAD", "text/html"],
    ["/models/seedream-5.5.js", "GET", "text/html"],
    ["/models/%2ehidden-5.5", "GET", "text/html"],
    ["/models//seedream-5.5", "GET", "text/html"],
    ["/models/seedream-5.5.map", "GET", "text/html"],
    ["/models/missing.css", "GET", "text/html"],
    ["/editor/scene-5.5", "GET", "text/html"],
    ["/motion/missing.css/", "HEAD", "text/html"],
    ["/assets/missing.js", "GET", "text/html"],
    ["/assets/missing.js/", "GET", "text/html"],
    ["/assets/subdir/missing", "GET", "text/html"],
    ["/assets/expired-12345678.js", "HEAD", "*/*"],
    ["/assets/old-12345678.js", "GET", "*/*"],
    ["/motion/.well-known/missing", "GET", "*/*"],
    ["/favicon.ico", "GET", "*/*"],
    ["/sitemap.xml", "GET", "*/*"],
    ["/motion/apple-touch-icon.png", "GET", "*/*"],
    ["/__od/missing", "GET", "*/*"],
    ["/__od/registry", "POST", "text/html"],
  ])("leaves %s (%s, Accept %s) as a 404", async (path, method, header) => {
    const response = await gateway().request(path, { method, headers: { accept: header } });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain(page);
  });

  it("keeps Design out of shell discovery until fixed Test Access is verified", async () => {
    const startupDir = join(tempDir, "design-discovery-shell");
    await mkdir(startupDir);
    await writeFile(
      join(startupDir, "index.html"),
      '<!doctype html><head><title>Shell</title></head><body><div id="root"></div></body>',
    );
    const app = createGateway({
      registry: {
        ...registry,
        products: [...registry.products, { name: "design", serviceUrl: "http://design.internal" }],
        appDelivery: ["design"],
      },
      shellDir: startupDir,
      deployment: "test",
      appStore: startupDir,
      appPointers: new Map([
        [
          "design",
          async () => {
            throw new Error("Unavailable Test graph");
          },
        ],
      ]),
      designTest: async (request) =>
        request.headers.get("cf-access-jwt-assertion") === "verified-fixture",
    });
    const origin = "https://apps-test.powerformer.net";
    for (const path of ["/", "/motion/explore"]) {
      const ordinary = await app.request(origin + path, { headers: accept });
      expect(ordinary.status).toBe(200);
      const html = await ordinary.text();
      expect(html).toContain('id="od-public-registry"');
      expect(html).not.toContain('"name":"design"');
      expect(ordinary.headers.get("cache-control")).toBe("no-store");
    }
    // A verified document exposes the full admitted registry.
    const admitted = await app.request(origin + "/", {
      headers: { ...accept, "cf-access-jwt-assertion": "verified-fixture" },
    });
    expect(admitted.status).toBe(200);
    expect(await admitted.text()).toContain('"name":"design"');
  });

  it("preserves the legacy Motion design document while Design is disabled", async () => {
    const response = await gateway().request("/design", { headers: accept });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(page);
  });

  it.each([
    "/models/opendesign%3Agpt-image-2.6-flare?t=1&t=2&next=%2F",
    "/models/opendesign%3Aseedream-5.5",
    "/models/fal%3Aprovider%2Fvideo-2.1",
    "/models/seedream-5.5/",
    "/models/hub/fable-5.2",
    "/model-hub/fable-5.2",
  ])("serves versioned Motion bookmarks as HTML documents for %s", async (path) => {
    const response = await gateway().request(path, { headers: accept });
    expect(response.status).toBe(200);
    expect(response.headers.get("vary")).toContain("Accept");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(page);
  });

  it("requires an enabled redirect owner for versioned model bookmarks", async () => {
    const app = createGateway({ registry: { products: [{ name: "motion" }] }, shellDir });
    const response = await app.request("/models/seedream-5.5", { headers: accept });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(page);
  });

  it("serves enabled product file-shaped document routes without swallowing asset misses", async () => {
    const app = createGateway({
      registry: {
        products: [
          { name: "example-design", serviceUrl: "http://example-design.example" },
          { name: "disabled" },
        ],
      },
      shellDir,
    });
    const route = "/example-design/projects/project/files/hello%20world.html";
    const document = await app.request(route, { headers: accept });
    expect(document.status).toBe(200);
    expect(document.headers.get("vary")).toContain("Accept");
    expect(await document.text()).toContain(page);
    const existing = await app.request("/example-design/existing.html", { headers: accept });
    expect(existing.status).toBe(200);
    expect(await existing.text()).toContain("Existing product file");
    for (const method of ["HEAD", "POST"]) {
      expect((await app.request(route, { method, headers: accept })).status).toBe(404);
    }
    for (const [path, headers] of [
      [route, { accept: "*/*" }],
      [route, { accept: "text/html;q=0,*/*" }],
      ["/disabled/projects/project/files/index.html", accept],
      ["/example-design/.hidden/index.html", accept],
      ["/example-design/%2ehidden/index.html", accept],
      ["/%65xample-design/projects/project/files/index.html", accept],
      ["/example-design//projects/project/files/index.html", accept],
      ["/example-design/external.html", accept],
      ["/example-design/projects/project/files/index.js.map", accept],
      ["/assets/missing.html", accept],
    ] as const) {
      expect((await app.request(path, { headers })).status).toBe(404);
    }
  });

  it("does not enable the shell without a directory", async () => {
    const response = await createGateway({ registry }).request("/motion/explore", {
      headers: accept,
    });
    expect(response.status).toBe(404);
  });
});
