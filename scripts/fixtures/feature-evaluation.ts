import { createHash } from "node:crypto";
import { featureTreeFixture } from "./feature-tree.ts";
import { createTestFlagProvider } from "../../registry/feature-evaluation.ts";

export const time = Date.parse("2027-01-01T00:00:00Z");
export const key = "example.get";
export const context = {
  environment: "test",
  plane: "runtime" as const,
  productId: "example",
  productEnabled: true,
  coarseFlags: { save: true },
  capabilities: ["cloudSave@1"],
  identity: { accountId: "qa-1", organizations: ["org-1"], work: { id: "work-1", version: "v1" } },
};

export function fixture(plane: "runtime" | "workbench" = "runtime") {
  const tree = featureTreeFixture("2027-01-31");
  tree.nodes[0]!.coarseFlagRef = "save";
  for (const node of tree.nodes) {
    if (node.controlPlane !== "group") node.controlPlane = plane;
  }
  const scope = {
    accounts: ["qa-1"],
    organizations: ["org-1"],
    rolloutId: "rollout-1",
    percentage: 100,
    ...(plane === "runtime" && { works: [{ id: "work-1", version: "v1" }] }),
  };
  return {
    environment: "test",
    plane,
    generation: 1,
    expiresAt: time + 60_000,
    tree,
    flags: Object.fromEntries(tree.nodes.map((node) => [node.nodeId, true])),
    kills: [] as string[],
    scopes: Object.fromEntries(
      tree.nodes
        .filter((node) => node.controlPlane !== "group")
        .map((node) => [node.nodeId, structuredClone(scope)]),
    ),
  };
}

export function registered(snapshot = fixture(), clock = () => time) {
  const bytes = JSON.stringify(snapshot);
  const registration = {
    digest: createHash("sha256").update(bytes).digest("hex"),
    generation: snapshot.generation,
    plane: snapshot.plane,
  };
  return { bytes, registration, provider: createTestFlagProvider(bytes, registration, clock) };
}
