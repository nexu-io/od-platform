import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, resolveConfig } from "vite";
import { expect, it } from "vitest";
import migration from "../../../registry/migration.json" with { type: "json" };
import shellPackage from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("..", import.meta.url));

async function buildCss(input: string) {
  const result = await build({
    root,
    logLevel: "silent",
    build: { write: false, rolldownOptions: { input } },
  });
  if (Array.isArray(result) || !("output" in result)) throw new Error("Expected one bundle");
  return result.output
    .flatMap((item) =>
      item.type === "asset" && item.fileName.endsWith(".css") ? [String(item.source)] : [],
    )
    .join("\n");
}

it("keeps shell and gateway styles compatible with browsers without light-dark()", () => {
  const cwd = join(root, "..");
  const files = globSync("{shell,gateway}/**/*.{css,html,ts,tsx,js,jsx}", {
    cwd,
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.test.*"],
  });
  expect(files).toContain(join("shell", "src", "styles", "tokens.css"));
  expect(
    files.filter((file) => /light-dark\s*\(/i.test(readFileSync(join(cwd, file), "utf8"))),
  ).toEqual([]);
});

it("emits the editor divider for both shell themes", async () => {
  const css = await buildCss(join(root, "src/styles/shell.css"));
  expect(css).not.toMatch(/light-dark\(/i);
  expect(css).toContain("--od-editor-divider-light:#00000014");
  expect(css).toContain("--od-editor-divider-dark:#ffffff1f");
  expect(css).toMatch(
    /:where\(\[data-od-ui\]\)\{[^}]*--od-editor-divider:var\(--od-editor-divider-light\)/,
  );
  expect(css).toMatch(
    /:where\(\[data-od-ui\]\[data-theme=dark\]\)\{[^}]*--od-editor-divider:var\(--od-editor-divider-dark\)/,
  );
});

it("preserves native light-dark() in composed product CSS", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "od-shell-css-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "swatch.css");
  writeFileSync(input, ".swatch { color: light-dark(white, black); }");

  const css = await buildCss(input);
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
