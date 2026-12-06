import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, resolveConfig } from "vite";
import { expect, it } from "vitest";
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
