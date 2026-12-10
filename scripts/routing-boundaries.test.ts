import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

it("enforces routing boundaries and permits only the registered dev adapters and SDK registry inputs", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "od-route-boundaries-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const files = {
    "apps/gateway/src/document-startup.ts": [
      'export * from "../../shell/src/sections.ts";',
      'export * from "../../../registry/sections.ts";',
    ],
    "apps/gateway/src/motion-document.ts": [
      'export type { Section } from "../../shell/src/sections.ts";',
      'export type Section = import("../../shell/src/sections.ts").Section;',
    ],
    "apps/gateway/src/motion-release.test.ts": ['export * from "../../shell/src/offer.ts";'],
    "apps/shell/vite.config.ts": [
      'export const migration = () => import("../gateway/src/migration.json");',
      'export * from "../../registry/sections.ts";',
    ],
    "apps/shell/src/example.ts": [
      'export * from "@opendesignai/gateway";',
      'export * from "../../../registry/feature-evaluation.ts";',
      'export * from "../../../registry/feature-scope.ts";',
      'export * from "../../../registry/feature-tree.ts";',
      'export * from "../../../registry/feature-probe.ts";',
      'export * from "../../../registry/feature-evaluation";',
      'export * from "../../../registry/feature-tree.js";',
    ],
    "registry/sections.ts": [
      'export * from "../apps/shell/src/sections.ts";',
      'export const gateway = () => import("@opendesignai/gateway");',
      "export const shell = () => import(`../apps/shell/src/sections.ts`);",
    ],
    "registry/stateful.ts": ["let count = 0;", "export const next = () => ++count;"],
    "packages/shell-sdk/src/index.ts": [
      'export type { CampaignPlacement } from "../../../registry/campaign-types.ts";',
      'export { RELEASE_HEADER } from "../../../registry/release.ts";',
      'export { next } from "../../../registry/stateful.ts";',
      'export type Settings = import("../../../registry/shell-settings.ts").ShellRuntimeSettings;',
      'export * from "../../../apps/shell/src/sections.ts";',
      'export * from "@opendesignai/gateway";',
    ],
    "packages/contracts/src/index.ts": [
      'export type { CampaignPlacement } from "../../../registry/campaign-types.ts";',
      'export * from "../../../apps/gateway/src/app.ts";',
    ],
    "packages/dev-runtime/src/gateway.ts": [
      'export * from "../../../apps/gateway/src/app.ts";',
      'export * from "../../../apps/gateway/src/registry.ts";',
      'export * from "../../../apps/gateway/src/shell.ts";',
    ],
    "packages/dev-runtime/src/vite.ts": [
      'export * from "../../../apps/gateway/src/shell.ts";',
      'export * from "../../../apps/gateway/src/app.ts";',
    ],
    "packages/dev-runtime/src/other.ts": ['export * from "../../../apps/gateway/src/app.ts";'],
    "packages/dev-runtime/scripts/build.ts": [
      'export * from "../../../apps/shell/src/shell-offer.ts";',
    ],
  };
  for (const [file, lines] of Object.entries(files)) {
    const path = join(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.join("\n"));
  }
  const result = spawnSync(
    join(root, "node_modules/.bin/oxlint"),
    ["--config", join(root, ".oxlintrc.json"), "--format", "json", ...Object.keys(files)],
    { cwd: directory, encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  const { diagnostics } = JSON.parse(result.stdout) as {
    diagnostics: { code: string; message: string; labels: { span: { line: number } }[] }[];
  };
  expect(
    diagnostics
      .filter(({ code }) => code === "platform(routing-boundaries)")
      .map(({ message, labels }) => `${message.split(/\. (?:Use|SDK)/)[0]}:${labels[0]?.span.line}`)
      .toSorted(),
  ).toEqual(
    [
      "apps/gateway/src/document-startup.ts must not depend on apps/shell/src/sections.ts:1",
      "apps/gateway/src/motion-document.ts must not depend on apps/shell/src/sections.ts:1",
      "apps/gateway/src/motion-document.ts must not depend on apps/shell/src/sections.ts:2",
      "apps/shell/vite.config.ts must not depend on apps/gateway/src/migration.json:1",
      "apps/shell/src/example.ts must not depend on apps/gateway:1",
      "apps/shell/src/example.ts must not depend on registry/feature-evaluation.ts:2",
      "apps/shell/src/example.ts must not depend on registry/feature-scope.ts:3",
      "apps/shell/src/example.ts must not depend on registry/feature-tree.ts:4",
      "apps/shell/src/example.ts must not depend on registry/feature-evaluation:6",
      "apps/shell/src/example.ts must not depend on registry/feature-tree.js:7",
      "registry/sections.ts must not depend on apps/shell/src/sections.ts:1",
      "registry/sections.ts must not depend on apps/gateway:2",
      "registry/sections.ts must not depend on apps/shell/src/sections.ts:3",
      "packages/shell-sdk/src/index.ts must not depend on registry/stateful.ts:3",
      "packages/shell-sdk/src/index.ts must not depend on registry/shell-settings.ts:4",
      "packages/shell-sdk/src/index.ts must not depend on apps/shell/src/sections.ts:5",
      "packages/shell-sdk/src/index.ts must not depend on apps/gateway:6",
      "packages/contracts/src/index.ts must not depend on registry/campaign-types.ts:1",
      "packages/contracts/src/index.ts must not depend on apps/gateway/src/app.ts:2",
      "packages/dev-runtime/src/gateway.ts must not depend on apps/gateway/src/shell.ts:3",
      "packages/dev-runtime/src/vite.ts must not depend on apps/gateway/src/app.ts:2",
      "packages/dev-runtime/src/other.ts must not depend on apps/gateway/src/app.ts:1",
    ].toSorted(),
  );
});
