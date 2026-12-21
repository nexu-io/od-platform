import { allowSameSite, studioGateway } from "./src/env.ts";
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

const sameSiteMarkers = ["OD_STUDIO_SAME_SITE_SIGNING_KEY", "sameSiteRouter", "sameSiteOrigin"];

export default defineConfig({
  define: { OD_STUDIO_ONLY: String(studioGateway), OD_INCLUDE_SAME_SITE: String(allowSameSite) },
  onSuccess(config) {
    const bundle = readFileSync(join(config.outDir, "main.mjs"), "utf8");
    if (
      /OD_STUDIO_GATEWAY|OD_STUDIO_ONLY|OD_SM_TEST_GATEWAY|OD_INCLUDE_SAME_SITE|OD_PROD_REMOTE_HOST/u.test(
        bundle,
      )
    )
      throw new Error("Gateway routing mode must be fixed at build time");
    for (const marker of sameSiteMarkers) {
      if (
        bundle.includes(marker) !==
        (allowSameSite && (!studioGateway || marker !== "sameSiteOrigin"))
      )
        throw new Error(`Unexpected presence or absence of ${marker} in gateway build`);
    }
  },
  entry: { main: "src/main.ts", "game-fixture-app": "../../fixtures/game-test/app.mjs" },
  format: "esm",
  platform: "node",
  dts: false,
  exports: false,
});
