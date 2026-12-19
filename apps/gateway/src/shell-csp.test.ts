import mount from "../../../registry/game-mount.json" with { type: "json" };
import { overlayOrigin } from "../../../registry/ogsd-game.ts";
import { productionOrigin } from "../../../registry/production-site.ts";
import { motionMount } from "../../../registry/shell-mount.ts";
import { productionGameRegistry, separateGame } from "./ogsd.ts";
import type { PublishedRegistry } from "./registry.ts";
import { Hono } from "hono";
import { gameOrigin } from "./game-session-request.ts";
import { serveShell } from "./shell.ts";
import { campaignSource } from "./campaigns.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { STARTUP_ASSET } from "../../../registry/document-startup.ts";
import { createGateway } from "./app.ts";
import { readShellHeaders } from "./env.ts";

const registry = { products: [{ name: "motion", serviceUrl: "https://motion.example" }] };
const report = "Content-Security-Policy-Report-Only";
const enforce = "Content-Security-Policy";
let shellDir: string;

beforeAll(async () => {
  shellDir = await mkdtemp(join(tmpdir(), "od-shell-csp-"));
  await writeFile(
    join(shellDir, "index.html"),
    '<html><head><style data-od-host>@layer od;</style><script id="od-initial-theme" data-od-locales="{}"></script><style></style><script></script></head><body><div id="root"></div></body></html>',
  );
  await writeFile(join(shellDir, "other.html"), "<title>Other</title>");
  const loading = {
    version: "1",
    providesHeader: true,
    html: "<div></div>",
    css: '[data-od-startup="motion"] { margin: 0; }',
  };
  await writeFile(
    join(shellDir, STARTUP_ASSET),
    JSON.stringify({ motion: { loading, preload: [] } }),
  );
});
afterAll(() => rm(shellDir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

it("leaves the production policy and markup unchanged by default", async () => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "production");
  vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", undefined);
  vi.stubEnv("OD_CSP_REPORT_ONLY", "default-src 'self'");
  const app = createGateway({ registry, shellDir, shellHeaders: readShellHeaders() });
  const response = await app.request("/motion/explore");
  expect(response.headers.get(report)).toBe("default-src 'self'");
  expect(await response.text()).not.toContain(" nonce=");
  vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", "true");
  expect(readShellHeaders).toThrow(/OD_SHELL_CSP_REPORT_ONLY/u);
});

it("uses a fresh nonce only at trusted insertion sites and keeps the enforced policy", async () => {
  vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", "1");
  vi.stubEnv("OD_CSP", "frame-ancestors 'none'");
  vi.stubEnv("OD_CSP_REPORT_ONLY", "default-src https:");
  const app = createGateway({ registry, shellDir, shellHeaders: readShellHeaders() });
  const nonces = new Set<string>();
  const head = await app.request("/motion/explore", { method: "HEAD" });
  expect(await head.text()).toBe("");
  const headNonce = head.headers.get(report)?.match(/'nonce-([^']+)'/u)?.[1];
  expect(headNonce).toBeTruthy();
  for (let request = 0; request < 2; request++) {
    const response = await app.request("/motion/explore");
    const policy = response.headers.get(report);
    const nonce = policy?.match(/'nonce-([^']+)'/u)?.[1] ?? "";
    expect(Buffer.from(nonce, "base64")).toHaveLength(16);
    nonces.add(nonce);
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(policy).toContain(`style-src-elem 'self' 'nonce-${nonce}'`);
    expect(policy).toContain("style-src-attr 'none'");
    expect(policy).not.toMatch(/unsafe-|https:|wss:|localhost|report-(?:uri|to)/u);
    expect(response.headers.get(enforce)).toBe("frame-ancestors 'none'");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const html = await response.text();
    expect(nonce).not.toBe(headNonce);
    expect(Number(response.headers.get("Content-Length"))).toBe(Buffer.byteLength(html));
    expect(html).toContain(`<script id="od-initial-theme" nonce="${nonce}"`);
    expect(html).toContain(`<style data-od-host nonce="${nonce}">`);
    expect(html).toContain(`<style data-od-host data-od-startup-style nonce="${nonce}">`);
    expect(html.match(/ nonce=/gu)).toHaveLength(3);
    expect(html).toContain("<style></style><script></script>");
  }
  expect(nonces.size).toBe(2);
  const missing = await app.request("/unknown");
  expect(missing.status).toBe(404);
  expect(missing.headers.get(report)).toContain("'nonce-");
  for (const path of ["/other.html", "/__od/registry", "/assets/missing.js", "/__od/preview"]) {
    const response = await app.request(path);
    expect(response.headers.has(report)).toBe(false);
  }
});

it("reports only the mounted Game media and preview sources on fixed Test", async () => {
  vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", "1");
  vi.stubEnv("OD_CSP", "frame-ancestors 'none'");
  const read = gameReader();
  const game = await read("/studios/game");
  expect(game.status).toBe(200);
  expect(game.headers.get(enforce)).toBe("frame-ancestors 'none'");
  const directives = game.headers.get(report)?.split("; ");
  expect(directives?.filter((value) => value.includes("https:"))).toEqual([
    "img-src 'self' data: https://releases.open-design.ai https://r.open-design.ai",
    "media-src 'self' https://releases.open-design.ai",
    "font-src 'self' https://releases.open-design.ai",
    "frame-src " + mount.fixedPreviewOrigin,
  ]);
  expect(directives).toContain("connect-src 'self'");
  const home = await read("/");
  expect(home.headers.get(report)).toContain("frame-src 'none'");
  expect(home.headers.get(report)).not.toContain("https:");
});

it.each(["production", "lane", "overlay"])(
  "allows community covers only in Game img-src on %s",
  async (site) => {
    vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", "1");
    const published = { products: [{ name: "game" }] };
    const read = gameReader(
      site === "production"
        ? productionGameRegistry(published, { productionGame: "paired" })
        : separateGame(published, { ...motionMount, testOverlay: site === "overlay" }),
    );
    const covers = "https://r.open-design.ai";
    const game = await read("/studios/game/explore");
    expect(game.status).toBe(200);
    const directives = game.headers.get(report)?.split("; ");
    expect(directives?.filter((value) => value.includes(covers))).toEqual([
      "img-src 'self' data: https://releases.open-design.ai " + covers,
    ]);
    expect((await read("/")).headers.get(report)).not.toContain(covers);
  },
);

function gameReader(
  gameRegistry: PublishedRegistry = { products: [{ name: "game" }], gameTestOidc: true },
) {
  const app = new Hono();
  app.use(serveShell(shellDir, gameRegistry, campaignSource(), readShellHeaders()));
  return (path: string) => app.request(gameOrigin + path, { headers: { accept: "text/html" } });
}

it.each(["0", "1"])(
  "limits the configured model origin to Game frame and connect reports (trial %s)",
  async (trial) => {
    const origin = "https://models.example.com:8443";
    vi.stubEnv("OD_GAME_MODEL_PREVIEW_ORIGIN", origin);
    vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", trial);
    vi.stubEnv("OD_CSP_REPORT_ONLY", "frame-src 'none'; connect-src 'self'; script-src 'self'");
    vi.stubEnv("OD_CSP", "frame-src 'none'");
    const read = gameReader();
    const game = await read("/studios/game");
    expect(game.headers.get(enforce)).toBe("frame-src 'none'");
    const sources = game.headers
      .get(report)
      ?.split("; ")
      .filter((value) => value.includes(origin));
    expect(sources?.toSorted()).toEqual([
      "connect-src 'self' " + origin,
      trial === "1"
        ? "frame-src " + mount.fixedPreviewOrigin + " " + origin
        : "frame-src " + origin,
    ]);
    for (const path of ["/", "/studios/motion", "/unknown"])
      expect((await read(path)).headers.get(report)).not.toContain(origin);
  },
);

it("refuses invalid model origins and leaves the model viewer disabled by default", () => {
  vi.stubEnv("OD_GAME_MODEL_PREVIEW_ORIGIN", undefined);
  vi.stubEnv("OD_GAME_STORAGE_ORIGIN", undefined);
  expect(readShellHeaders()).not.toHaveProperty("gameModelOrigin");
  expect(readShellHeaders()).not.toHaveProperty("gameStorageOrigin");
  for (const value of [
    "http://models.example",
    "https://*.example",
    "https://a.example/path",
    "https://user@models.example",
    "https://models.example;script-src https:",
  ]) {
    vi.stubEnv("OD_GAME_MODEL_PREVIEW_ORIGIN", value);
    expect(readShellHeaders).toThrow(/OD_GAME_MODEL_PREVIEW_ORIGIN/u);
    vi.stubEnv("OD_GAME_MODEL_PREVIEW_ORIGIN", undefined);
    vi.stubEnv("OD_GAME_STORAGE_ORIGIN", value);
    expect(readShellHeaders).toThrow(/OD_GAME_STORAGE_ORIGIN/u);
    vi.stubEnv("OD_GAME_STORAGE_ORIGIN", undefined);
  }
});

it.each(["0", "1"])("reports Game storage for fetch and media (trial %s)", async (trial) => {
  const storage = "https://objects.example.com";
  vi.stubEnv("OD_GAME_STORAGE_ORIGIN", storage);
  vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", trial);
  vi.stubEnv("OD_CSP_REPORT_ONLY", "frame-src 'none'; connect-src 'self'; img-src 'self'");
  vi.stubEnv("OD_CSP", "connect-src 'self'");
  for (const model of [undefined, "https://models.example.com"]) {
    vi.stubEnv("OD_GAME_MODEL_PREVIEW_ORIGIN", model);
    const read = gameReader();
    const game = await read("/studios/game");
    const directives = game.headers.get(report)?.split("; ");
    expect(directives?.filter((value) => value.includes(storage))).toEqual([
      ["connect-src 'self'", model, storage].filter(Boolean).join(" "),
      ...(trial === "1" ? ["media-src 'self' https://releases.open-design.ai " + storage] : []),
    ]);
    expect(game.headers.get(enforce)).toBe("connect-src 'self'");
    expect((await read("/")).headers.get(report)).not.toContain(storage);
  }
});

it.each([
  [overlayOrigin, "https://vela-api.powerformer.net", "https://amr-api.open-design.ai"],
  [productionOrigin, "https://amr-api.open-design.ai", "https://vela-api.powerformer.net"],
] as const)(
  "scopes guide reports to mounted Motion and its own identity service on %s",
  async (exitOrigin, identity, other) => {
    vi.stubEnv("OD_SHELL_CSP_REPORT_ONLY", "1");
    const enforced = "script-src 'self'; style-src 'self'; frame-src 'none'";
    vi.stubEnv("OD_CSP", enforced);
    const read = gameReader({
      ...motionMount,
      exitOrigin,
      serviceBase: motionMount.servicePrefix,
      products: [{ name: "motion" }],
    });
    const page = await read("/motion");
    expect(page.headers.get(enforce)).toBe(enforced);
    const policy = page.headers.get(report)!;
    const files = "https://r.open-design.ai/files/";
    const nonce = policy.match(/'nonce-[^']+'/u)?.[0];
    expect(nonce).toBeTruthy();
    const directives = policy.split("; ");
    expect(directives).toEqual(
      expect.arrayContaining([
        "base-uri " + files,
        "script-src 'self' " + nonce,
        "style-src-attr 'unsafe-inline'",
        "img-src 'self' data: " + files,
        "media-src 'self' " + files,
        "object-src 'none'",
        "frame-ancestors 'none'",
      ]),
    );
    expect(policy).toContain(`frame-src 'self' blob: ${identity} ${files}`);
    expect(policy).toContain(
      `connect-src 'self' ${files} https://tracert-analytics.com/t/events https://api.github.com/repos/nexu-io/openmotion`,
    );
    const external = directives
      .find((value) => value.startsWith("script-src-elem "))
      ?.split(" ")
      .filter((part) => part.startsWith("https:"));
    expect(external).toHaveLength(2);
    for (const url of external ?? []) {
      expect(url.startsWith(files)).toBe(true);
      expect(url.slice(files.length)).toMatch(/^[a-f0-9]{64}$/u);
    }
    for (const kind of ["script", "style"]) {
      const directive = directives.find((value) => value.startsWith(kind + "-src-elem "));
      expect(directive).toContain(`'self' ${nonce} ${files}`);
      expect(directive?.match(/'sha256-[a-zA-Z0-9+/]{43}='/gu)).toHaveLength(
        kind === "script" ? 3 : 1,
      );
      expect(directive).not.toContain("unsafe-inline");
    }
    expect(policy).not.toContain(other);
    expect(policy).not.toMatch(/\*|unsafe-eval|report-(?:to|uri)/u);
    expect((await read("/motion/unknown")).headers.get(report)).not.toContain(files);
  },
);
