import featureTree from "../../registry/feature-tree.json" with { type: "json" };
import { validateFeatureTree } from "../../registry/feature-tree.ts";

export function validatePublishedFeatureTree() {
  for (const warning of validateFeatureTree(
    featureTree,
    featureTree,
    new Date().toISOString().slice(0, 10),
  ))
    console.warn(warning);
}
