import type { CapabilityId } from "../packages/contracts/src/capability-id.ts";

export interface FeatureNode {
  nodeId: string;
  productId: string;
  parentId: string | null;
  kind: "product" | "capability" | "feature" | "subfeature";
  name: string;
  controlPlane: "group" | "workbench" | "runtime";
  coarseFlagRef?: string;
  capabilityRef?: CapabilityId;
  owner: string;
  team?: string;
  cardRef: string;
  status: "development" | "rollout" | "full" | "retiring";
  reviewAt?: string;
  cleanupAt?: string;
}

export interface FeatureTree {
  schemaVersion: 1;
  parentDeny: "deny-descendants";
  nodes: FeatureNode[];
  tombstones: string[];
}
