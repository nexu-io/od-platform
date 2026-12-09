import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import schema from "../../packages/contracts/schema/feature-tree.v1.json" with { type: "json" };
import type { FeatureTree } from "../../registry/feature-tree-types.ts";

const shape = new Ajv2020({ allErrors: true, strict: true }).compile<FeatureTree>(schema);
const kinds = ["product", "capability", "feature", "subfeature"];
const legacy = /^(session|billing|tracking|i18n|storage|projects|chrome|events|models)@1$/u;

function readTree(value: unknown): FeatureTree {
  if (!shape(value)) throw new Error(`Invalid feature tree: ${JSON.stringify(shape.errors)}`);
  return value;
}

function checkDate(date: string, label: string) {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    throw new Error(`${label}: invalid UTC date ${date}`);
}

export function validateFeatureTree(value: unknown, previous: unknown, today: string): string[] {
  checkDate(today, "today");
  const tree = readTree(value);
  const base = readTree(previous);
  const nodes = new Map(tree.nodes.map((node) => [node.nodeId, node]));
  const oldNodes = new Map(base.nodes.map((node) => [node.nodeId, node]));
  const tombstones = new Set(tree.tombstones);
  const parents = new Set(tree.nodes.map((node) => node.parentId));
  const warnings: string[] = [];
  if (nodes.size !== tree.nodes.length) throw new Error("Duplicate nodeId");
  for (const node of tree.nodes) {
    const { nodeId: id, productId, parentId, kind, controlPlane, capabilityRef } = node;
    const parent = parentId === null ? undefined : nodes.get(parentId);
    if (tombstones.has(id)) throw new Error(`${id}: tombstoned ID`);
    if (
      kind === "product"
        ? parentId !== null || id !== productId
        : !parent ||
          parent.productId !== productId ||
          kinds.indexOf(parent.kind) !== kinds.indexOf(kind) - 1
    )
      throw new Error(`${id}: invalid parent, product or hierarchy`);
    if (controlPlane === "group" && !parents.has(id))
      throw new Error(`${id}: group must have children`);
    if (
      kind === "capability" &&
      (capabilityRef ? legacy.test(capabilityRef) : controlPlane !== "group")
    )
      throw new Error(`${id}: capability must reference a new exact major`);
    const old = oldNodes.get(id);
    if (
      old &&
      (old.productId !== productId ||
        old.kind !== kind ||
        (kind === "capability" && old.capabilityRef !== capabilityRef))
    )
      throw new Error(`${id}: node identity changed`);
    if (old?.status === "retiring" && node.status !== "retiring")
      throw new Error(`${id}: retirement is permanent`);
    for (const date of [node.reviewAt, node.cleanupAt]) {
      if (date === undefined) continue;
      checkDate(date, id);
      if (date >= today) continue;
      if (!isDeepStrictEqual(old, node)) throw new Error(`${id}: expired date ${date}`);
      warnings.push(`${id}: overdue ${date}; owner review required before any new enablement`);
    }
  }
  for (const old of base.nodes) {
    if (!nodes.has(old.nodeId) && !(old.status === "retiring" && tombstones.has(old.nodeId)))
      throw new Error(`${old.nodeId}: retire before removing and retain a tombstone`);
  }
  for (const id of base.tombstones) {
    if (!tombstones.has(id)) throw new Error(`${id}: permanent tombstone missing`);
  }
  for (const id of tombstones) {
    if (!oldNodes.has(id) && !base.tombstones.includes(id))
      throw new Error(`${id}: unknown tombstone`);
  }
  return warnings;
}
