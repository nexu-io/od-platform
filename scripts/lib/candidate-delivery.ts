import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import receiptSchema from "../../registry/contract-receipt.schema.json" with { type: "json" };
import type { FeatureTree } from "../../registry/feature-tree-types.ts";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex, json, sha256, verifySourceIndex } from "./contract-index.ts";
import { validateFeatureTree } from "../../registry/feature-tree.ts";

type SourceIndex = ReturnType<typeof verifySourceIndex>;
type Delivery = { nodeId: string; deliveryId: string };
const names = ["@opendesignai/contracts", "@opendesignai/shell-sdk"];
const shape = new Ajv2020({ strict: true })
  .addSchema(receiptSchema, "contract-receipt")
  .getSchema<Delivery[]>("contract-receipt#/$defs/deliveries")!;

export function sharedProducerChanged(previous: SourceIndex, current: SourceIndex) {
  for (const name of names) {
    if (!Object.hasOwn(previous.producers, name) || !Object.hasOwn(current.producers, name))
      throw new Error(`Missing shared producer ${name}`);
  }
  return names.some(
    (name) => !isDeepStrictEqual(previous.producers[name], current.producers[name]),
  );
}

export function candidateDeliveries(
  previous: SourceIndex,
  current: SourceIndex,
  binding: unknown,
  tree: unknown,
  mergeAt: string,
) {
  if (!sharedProducerChanged(previous, current))
    throw new Error("No shared producer change; refusing inherited delivery mapping");
  if (!isRecord(binding) || !shape(binding.deliveries))
    throw new Error("Invalid reviewed delivery pairs");
  const deliveries = binding.deliveries as Delivery[];
  assertIndex(
    {
      previousSourceIndexSha256: sha256(json(previous)),
      sourceIndexSha256: sha256(json(current)),
      deliveries,
    },
    binding,
    "reviewed delivery mapping",
  );
  validateFeatureTree(tree, tree, mergeAt.slice(0, 10));
  const registry = tree as FeatureTree;
  const used = new Set<string>();
  for (const { nodeId, deliveryId } of deliveries) {
    const producer = names.find((name) => nodeId === `shared.${name.split("/")[1]}`);
    const registered = registry.nodes.some((node) => node.nodeId === nodeId);
    if (
      producer &&
      (registered || isDeepStrictEqual(previous.producers[producer], current.producers[producer]))
    )
      throw new Error("Ambiguous or unchanged shared producer");
    if (used.has(deliveryId) || (!producer && !registered))
      throw new Error("Duplicate deliveryId or unregistered feature node");
    used.add(deliveryId);
  }
  return deliveries;
}
