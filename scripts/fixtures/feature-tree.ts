import type { FeatureTree } from "../../registry/feature-tree-types.ts";

const ids = ["example", "example.save", "example.persist", "example.get"] as const;
export function featureTreeFixture(today: string): FeatureTree {
  const kinds = ["product", "capability", "feature", "subfeature"] as const;
  return {
    schemaVersion: 1,
    parentDeny: "deny-descendants",
    tombstones: [],
    nodes: ids.map((nodeId, i) => ({
      nodeId,
      productId: "example",
      parentId: ids[i - 1] ?? null,
      kind: kinds[i]!,
      name: nodeId,
      controlPlane: i < 2 ? "group" : "runtime",
      ...(i === 1 ? { capabilityRef: "cloudSave@1" as const } : {}),
      owner: "fixture-team",
      cardRef: "plane:00000000-0000-4000-8000-000000000001",
      reviewAt: today,
      status: "development",
    })),
  };
}
