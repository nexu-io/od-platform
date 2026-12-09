import { expect, it, vi } from "vitest";
import {
  changeLevel,
  doesNotExpand,
  readChangeRequest,
  strictlyReduces,
  type ChangeRequest,
} from "./feature-change.ts";

const request: ChangeRequest = {
  nodeId: "example.get",
  field: "works",
  value: [{ id: "work-1", version: "v1" }],
  expectedGeneration: 1,
  policyRevision: "p1",
  approvalRef: "ref",
  actionId: "a1",
  changeId: "c1",
  rolloutId: "r1",
  reason: "fixture",
  deliveries: [{ nodeId: "example.get", deliveryId: "d1" }],
};

it("binds a canonical independent approval digest and copies request data", () => {
  const first = readChangeRequest(request);
  const reordered = Object.fromEntries(Object.entries(request).toReversed());
  expect(readChangeRequest({ ...reordered, value: [{ version: "v1", id: "work-1" }] }).digest).toBe(
    first.digest,
  );
  expect(readChangeRequest({ ...request, expectedGeneration: 2 }).digest).not.toBe(first.digest);
  expect(readChangeRequest({ ...request, approvalRef: "ref2" }).digest).not.toBe(first.digest);
  expect(readChangeRequest({ ...request, value: [] }).digest).not.toBe(first.digest);
  expect(first.request).toEqual(request);
  expect(first.request.deliveries).not.toBe(request.deliveries);
});

const sparse: unknown[] = [];
sparse.length = 1;

it.each([
  { value: undefined },
  { value: [null] },
  { value: [{ id: "work-1", version: "v1", extra: undefined }] },
  { value: [{ id: "work-1", version: " " }] },
  { field: "accounts", value: [""] },
  { field: "accounts", value: [42] },
  { deliveries: [{ nodeId: "*", deliveryId: "d1" }] },
  { value: sparse },
  { deliveries: sparse },
  { deliveries: [] },
  { deliveries: [null] },
  { deliveries: [request.deliveries[0], request.deliveries[0]] },
  { deliveries: [{ nodeId: " example.get", deliveryId: "d1" }] },
  { expectedGeneration: 0 },
  { expectedGeneration: 1.5 },
  { policyRevision: "" },
  { approvalRef: " ref" },
  { nodeId: "*" },
  { field: "unknown" },
  { field: "percentage", value: 101 },
  { field: "percentage", value: 0.5 },
  { field: "flag", value: "true" },
  { deliveries: [{ nodeId: "example.get", deliveryId: "d1", extra: undefined }] },
  { extra: true },
])("rejects malformed change %j", (patch) => {
  expect(() => readChangeRequest({ ...request, ...patch })).toThrow("Invalid change request");
});

it.each([
  ["*", "kill", 0],
  ["example", "flag", 1],
  ["example", "accounts", 2],
  ["example", "deniedOrganizations", 2],
  ["example", "works", 3],
  ["example", "percentage", 4],
  ["*", "percentage", -1],
  ["", "flag", -1],
  [" * ", "kill", -1],
  ["example", "unknown", -1],
] as const)("binds %s / %s to level %d", (nodeId, field, level) => {
  expect(changeLevel(nodeId, field)).toBe(level);
});

it.each([
  ["kill", false, true, true],
  ["kill", true, true, false],
  ["kill", true, false, false],
  ["percentage", 50, 0, true],
  ["percentage", 50, 50, false],
  ["percentage", 50, 100, false],
  ["percentage", 50, -1, false],
  ["percentage", Infinity, 50, false],
  ["percentage", 200, 150, false],
  ["percentage", 50.5, 25, false],
  ["flag", true, false, false],
  ["accounts", ["qa-1"], [], false],
] as const)("guard strict reduction %s %j to %j", (field, before, after, expected) => {
  expect(strictlyReduces(field, before, after)).toBe(expected);
});

it.each([
  ["flag", false, true, false],
  ["flag", undefined, false, true],
  ["flag", "true", "true", false],
  ["kill", null, true, false],
  ["percentage", 101, 101, false],
  ["accounts", undefined, ["qa-1"], false],
  ["organizations", undefined, null, false],
  ["deniedAccounts", undefined, sparse, false],
  ["unknown", undefined, [], false],
  ["flag", true, true, true],
  ["flag", true, false, true],
  ["kill", true, false, false],
  ["kill", true, true, true],
  ["percentage", 50, 50, true],
  ["percentage", 50, 25, true],
  ["percentage", 25, 50, false],
  ["accounts", ["qa-1"], ["qa-1", "qa-2"], false],
  ["accounts", ["qa-1", "qa-2"], ["qa-1"], true],
  ["organizations", undefined, ["org-1"], true],
  ["organizations", ["org-1"], undefined, false],
  ["deniedOrganizations", ["org-1"], [], false],
  ["deniedOrganizations", undefined, ["org-1"], true],
  ["works", [{ id: "work-1", version: "v1" }], [{ id: "work-1", version: "v2" }], false],
] as const)("lifecycle non-expansion %s %j to %j", (field, before, after, expected) => {
  expect(doesNotExpand(field, before, after)).toBe(expected);
});

it("copies exact own data without invoking accessors", () => {
  const source = structuredClone(request);
  const read = readChangeRequest(source).request;
  source.deliveries[0]!.deliveryId = "other";
  (source.value as { id: string }[])[0]!.id = "other";
  expect(read).toEqual(request);
  expect(() => readChangeRequest({ ...request, [Symbol("extra")]: true })).toThrow(
    "Invalid change request",
  );
  const getter = vi.fn<() => void>();
  const invalid = Object.defineProperty({ ...request }, "value", { get: getter });
  expect(() => readChangeRequest(invalid)).toThrow("Invalid change request");
  expect(getter).not.toHaveBeenCalled();
  const hidden = Object.defineProperty({ ...request }, "extra", { value: true });
  expect(() => readChangeRequest(hidden)).toThrow("Invalid change request");
});
