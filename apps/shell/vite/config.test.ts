import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, resolveConfig } from "vite";
import { expect, it } from "vitest";
import migration from "../../../registry/migration.json" with { type: "json" };
import shellPackage from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("..", import.meta.url));

it("keeps native light-dark() in production CSS", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "od-shell-css-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "swatch.css");
  writeFileSync(input, ".swatch { color: light-dark(white, black); }");

  const result = await build({
    root,
    logLevel: "silent",
    build: { write: false, rolldownOptions: { input } },
  });
  if (Array.isArray(result) || !("output" in result)) throw new Error("Expected one bundle");
  const css = result.output
    .flatMap((item) =>
      item.type === "asset" && item.fileName.endsWith(".css") ? [String(item.source)] : [],
    )
    .join("\n");
  expect(css).toContain("light-dark(");
  expect(css).not.toContain("--lightningcss-");
});

it("resolves all shared product dependencies from the shell", async () => {
  const config = await resolveConfig({ root }, "build");
  expect(config.resolve.dedupe).toEqual([
    "react",
    "react-dom",
    "react-router",
    "@opendesignai/contracts",
    "@opendesignai/shell-sdk",
  ]);
  expect(shellPackage.dependencies).toMatchObject({ "@opendesignai/shell-sdk": "workspace:*" });
});

it("uses the registry migration routes in both dev and preview proxy tables", async () => {
  const config = await resolveConfig({ root }, "serve");
  for (const proxy of [config.server.proxy, config.preview.proxy]) {
    const patterns = Object.keys(proxy ?? {}).filter((pattern) => pattern.startsWith("^"));
    const matches = (url: string) => patterns.some((pattern) => new RegExp(pattern).test(url));
    for (const prefix of migration.prefixes) {
      expect(matches(prefix)).toBe(true);
      expect(matches(`${prefix}/child?limit=5`)).toBe(true);
      expect(matches(`${prefix}-other`)).toBe(false);
    }
    for (const path of migration.paths) {
      expect(matches(path)).toBe(true);
      expect(matches(`${path}?limit=5`)).toBe(true);
      expect(matches(`${path}/child`)).toBe(false);
      expect(matches(`${path}-other`)).toBe(false);
    }
  }
});
it("maps every startup locale to its actual emitted dynamic entry", async () => {
  const result = await build({
    root,
    logLevel: "silent",
    build: { write: false, manifest: true },
  });
  if (Array.isArray(result) || !("output" in result)) throw new Error("Expected one bundle");
  const asset = (file: string) =>
    result.output.find((item) => item.type === "asset" && item.fileName === file);
  const html = asset("index.html");
  const metadata = asset(".vite/manifest.json");
  if (html?.type !== "asset" || metadata?.type !== "asset")
    throw new Error("Missing shell HTML or manifest");
  const manifest = JSON.parse(String(metadata.source)) as import("vite").Manifest;
  const encoded = /data-od-locales="([^"]+)"/.exec(String(html.source))?.[1];
  expect(encoded).toBeDefined();
  const locales = JSON.parse(encoded!.replaceAll("&quot;", '"')) as Record<string, string>;
  const localeEntries = Object.entries(manifest).filter(([id]) =>
    /^src\/i18n\/locales\/[^/]+\.json$/.test(id),
  );
  expect(Object.keys(locales)).toHaveLength(localeEntries.length);
  expect(localeEntries.length).toBeGreaterThan(1);
  for (const [id, entry] of localeEntries) {
    expect(entry.isDynamicEntry).toBe(true);
    expect(locales[id.split("/").at(-1)!.replace(".json", "")]).toBe(`/${entry.file}`);
  }
});
