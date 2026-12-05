import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe("gateway shell", () => {
  let shellDir: string;

  beforeAll(async () => {
    shellDir = await mkdtemp(join(tmpdir(), "od-shell-"));
    for (const [path, body] of Object.entries({
      "index.html": page,
      "assets/app-aB2_cD3-.js": "fixture script",
      "assets/icon.svg": "<svg/>",
      "api/other/projects": "static collision",
      "__od/registry": "static collision",
      "mcp/index.html": "static collision",
      readyz: "static collision",
    })) {
      const file = join(shellDir, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, body);
    }
  });

  afterAll(async () => {
    await rm(shellDir, { recursive: true, force: true });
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
    ["/api/legacy", "http://motion.example/api/legacy"],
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
  ])(
    "keeps the upstream response for %s ahead of static files and HTML fallback",
    async (path, upstream) => {
      const response = await gateway().request(path, { headers: accept });
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(upstream);
    },
  );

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

  it.each([
    ["/", "GET"],
    ["/motion/projects/draft.v2?tab=mine", "GET"],
    ["/motion/projects/draft.v2", "HEAD"],
  ])("serves non-cacheable HTML for %s (%s)", async (path, method) => {
    const response = await gateway().request(path, { method, headers: accept });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Accept");
    expect(await response.text()).toBe(method === "HEAD" ? "" : page);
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
    ["/", "GET", "*/*"],
    ["/motion/projects", "GET", "application/json"],
    ["/motion/projects", "GET", "text/html;q=0, */*"],
    ["/motion/projects", "POST", "text/html"],
    ["/assets/missing.js", "GET", "text/html"],
    ["/.well-known/missing", "GET", "text/html"],
    ["/__od/missing", "GET", "text/html"],
    ["/__od/registry", "POST", "text/html"],
  ])("leaves %s (%s, Accept %s) as a 404", async (path, method, header) => {
    const response = await gateway().request(path, { method, headers: { accept: header } });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(page);
  });

  it("does not enable the shell without a directory", async () => {
    const response = await createGateway({ registry }).request("/motion/explore", {
      headers: accept,
    });
    expect(response.status).toBe(404);
  });
});
