import { studioGateway } from "./src/env.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "tsdown";
import featureTree from "../../registry/feature-tree.json" with { type: "json" };
import { validateFeatureTree } from "../../registry/feature-tree.ts";

for (const warning of validateFeatureTree(
  featureTree,
  featureTree,
  new Date().toISOString().slice(0, 10),
))
  console.warn(warning);

export default defineConfig({
  define: { OD_STUDIO_ONLY: String(studioGateway) },
  onSuccess(config) {
    const bundle = readFileSync(join(config.outDir, "main.mjs"), "utf8");
    if (/OD_STUDIO_GATEWAY|OD_STUDIO_ONLY/u.test(bundle))
      throw new Error("Gateway routing mode must be fixed at build time");
    for (const marker of [
      "OD_STUDIO_SAME_SITE_SIGNING_KEY",
      "sameSiteRouter",
      "studio-origin.open-design.ai",
    ])
      if (bundle.includes(marker) !== studioGateway)
        throw new Error("Invalid Studio gateway bundle");
  },
  entry: { main: "src/main.ts", "game-fixture-app": "../../fixtures/game-test/app.mjs" },
  format: "esm",
  platform: "node",
  dts: false,
  exports: false,
});
