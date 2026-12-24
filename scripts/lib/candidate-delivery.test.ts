import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { candidateDeliveries, sharedProducerChanged } from "./candidate-delivery.ts";
import { json, repositoryFiles, sha256, verifySourceIndex } from "./contract-index.ts";

const root = resolve(import.meta.dirname, "../..");
const current = verifySourceIndex(repositoryFiles(root));
const previous = structuredClone(current);
previous.producers["@opendesignai/contracts"]!.version = "0.0.0";
const time = "2026-12-09T00:00:00Z";
const pair = { nodeId: "example", deliveryId: "fixture-1" };
const binding = {
  previousSourceIndexSha256: sha256(json(previous)),
  sourceIndexSha256: sha256(json(current)),
  deliveries: [pair],
};
const node = {
  nodeId: "example",
  productId: "example",
  parentId: null,
  kind: "product",
  name: "Fixture",
  controlPlane: "workbench",
  owner: "fixture",
  cardRef: "plane:00000000-0000-4000-8000-000000000001",
  status: "development",
  reviewAt: "2027-01-01",
};
const tree = { schemaVersion: 1, parentDeny: "deny-descendants", nodes: [node], tombstones: [] };
const validate = (mapping: unknown = binding, registry: unknown = tree) =>
  candidateDeliveries(previous, current, mapping, registry, time);

describe("reviewed candidate delivery binding", () => {
  it("requires a shared producer change and maps only registered nodes", () => {
    expect(sharedProducerChanged(previous, current)).toBe(true);
    expect(sharedProducerChanged(current, current)).toBe(false);
    const missing = structuredClone(current);
    delete missing.producers["@opendesignai/shell-sdk"];
    expect(() => sharedProducerChanged(previous, missing)).toThrow("Missing shared producer");
    expect(validate()).toEqual([pair]);
    expect(() => candidateDeliveries(current, current, binding, tree, time)).toThrow(
      "refusing inherited delivery mapping",
    );
  });
  it.each([
    { ...binding, sourceIndexSha256: "a".repeat(64) },
    { ...binding, previousSourceIndexSha256: "a".repeat(64) },
    { ...binding, unexpected: true },
    { ...binding, deliveries: [] },
    { ...binding, deliveries: [{ ...pair, deliveryId: " " }] },
    { ...binding, deliveries: [{ ...pair, nodeId: "Example" }] },
    { ...binding, deliveries: [{ ...pair, extra: true }] },
  ])("rejects stale or malformed mapping %j", (mapping) => {
    expect(() => validate(mapping)).toThrow(/reviewed delivery (mapping|pairs)/);
  });
  it.each([
    { ...tree, nodes: [] },
    { ...tree, nodes: [node, node] },
    { ...tree, tombstones: [node.nodeId] },
    { ...tree, nodes: [{ ...node, cardRef: " " }] },
  ])("rejects invalid tree association %j", (registry) => {
    expect(() => validate(binding, registry)).toThrow(
      /unregistered feature node|Duplicate nodeId|tombstoned ID|Invalid feature tree/,
    );
  });
  it("binds a shared delivery only to its changed producer without a feature node", () => {
    const shared = { ...pair, nodeId: "shared.contracts" };
    const mapping = { ...binding, deliveries: [shared] };
    expect(validate(mapping, { ...tree, nodes: [] })).toEqual([shared]);
    expect(() =>
      validate({ ...binding, deliveries: [{ ...pair, nodeId: "shared.shell-sdk" }] }),
    ).toThrow("unchanged shared producer");
    expect(() =>
      validate(mapping, {
        ...tree,
        nodes: [{ ...node, nodeId: shared.nodeId, productId: shared.nodeId }],
      }),
    ).toThrow("Ambiguous");
  });
  it("rejects a delivery ID reused for another registered node", () => {
    const other = { ...node, nodeId: "other", productId: "other" };
    expect(() =>
      validate(
        {
          ...binding,
          deliveries: [pair, { ...pair, nodeId: "other" }],
        },
        { ...tree, nodes: [node, other] },
      ),
    ).toThrow("Duplicate deliveryId");
  });
  it.each([
    ["eligible", "HEAD"],
    ["metadata", "a".repeat(40), "1e2", "2", "/tmp"],
    ["eligible", "a".repeat(40), "extra"],
  ])("rejects ambiguous candidate source CLI arguments %j", (...args) => {
    expect(() =>
      execFileSync(process.execPath, ["scripts/contract-candidate-source.ts", ...args], {
        cwd: root,
        stdio: "pipe",
      }),
    ).toThrow("Usage: contract-candidate-source.ts");
  });
});
