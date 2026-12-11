import type { FeatureTree } from "./feature-tree-types.ts";
import { parseFeatureSnapshot, snapshotEvaluator, type Registration } from "./feature-snapshot.ts";
import { validateFeatureTree } from "./feature-tree.ts";

export type { Registration };

export function readSnapshot(bytes: string, registration: Registration, now: number) {
  return parseFeatureSnapshot(bytes, registration, now, (tree) => {
    validateFeatureTree(tree, tree, new Date(now).toISOString().slice(0, 10));
    return tree as FeatureTree;
  });
}

export function createTestFlagProvider(bytes: string, registration: Registration, now = Date.now) {
  try {
    return snapshotEvaluator(readSnapshot(bytes, registration, now()), now);
  } catch {
    return snapshotEvaluator(undefined, now);
  }
}
