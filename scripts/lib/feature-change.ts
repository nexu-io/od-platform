import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../registry/motion-delivery.ts";

const levelFields = [
  [],
  ["flag", "kill"],
  ["accounts", "organizations", "deniedAccounts", "deniedOrganizations"],
  ["works", "deniedWorks"],
  ["percentage"],
];
const stringFields = [
  "actionId",
  "approvalRef",
  "changeId",
  "field",
  "nodeId",
  "policyRevision",
  "reason",
  "rolloutId",
] as const;
const requestFields = [...stringFields, "deliveries", "expectedGeneration", "value"].toSorted();

export type ChangeRequest = Record<(typeof stringFields)[number], string> & {
  value: unknown;
  expectedGeneration: number;
  deliveries: { nodeId: string; deliveryId: string }[];
};

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function changeLevel(nodeId: string, field: string) {
  if (!identifier(nodeId)) return -1;
  if (nodeId === "*") return field === "kill" ? 0 : -1;
  return levelFields.findIndex((fields) => fields.includes(field));
}

function data(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && "value" in descriptor ? descriptor.value : undefined;
}

function record(value: unknown, fields: readonly string[]) {
  if (
    !isRecord(value) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== fields.length
  )
    return undefined;
  const copied: Record<string, unknown> = {};
  for (const key of fields) {
    const item = data(value, key);
    if (item === undefined) return undefined;
    copied[key] = item;
  }
  return copied;
}

function array<T>(value: unknown, copy: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const size: unknown = Object.getOwnPropertyDescriptor(value, "length")?.value;
  if (
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > 10_000 ||
    Reflect.ownKeys(value).length !== size + 1
  )
    return undefined;
  const copied: T[] = [];
  for (let i = 0; i < size; i++) {
    const item = copy(data(value, String(i)));
    if (item === undefined) return undefined;
    copied.push(item);
  }
  return copied;
}

function work(value: unknown) {
  const item = record(value, ["id", "version"]);
  return item && identifier(item.id) && identifier(item.version)
    ? { id: item.id, version: item.version }
    : undefined;
}

function delivery(value: unknown) {
  const item = record(value, ["deliveryId", "nodeId"]);
  return item && identifier(item.deliveryId) && identifier(item.nodeId) && item.nodeId !== "*"
    ? { deliveryId: item.deliveryId, nodeId: item.nodeId }
    : undefined;
}

function percentage(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

function readValue(field: string, value: unknown) {
  const level = changeLevel("node", field);
  if (level === 1) return typeof value === "boolean" ? value : undefined;
  if (level === 2) return array(value, (item) => (identifier(item) ? item : undefined));
  if (level === 3) return array(value, work);
  return level === 4 && percentage(value) ? value : undefined;
}

export function readChangeRequest(input: unknown) {
  const raw = record(input, requestFields);
  if (
    !raw ||
    !identifier(raw.nodeId) ||
    !identifier(raw.field) ||
    changeLevel(raw.nodeId, raw.field) < 0 ||
    !stringFields.every((key) => identifier(raw[key])) ||
    typeof raw.expectedGeneration !== "number" ||
    !Number.isSafeInteger(raw.expectedGeneration) ||
    raw.expectedGeneration < 1
  )
    throw new Error("Invalid change request");
  const deliveries = array(raw.deliveries, delivery);
  const value = readValue(raw.field, raw.value);
  if (
    value === undefined ||
    !deliveries?.length ||
    new Set(deliveries.map((item) => item.deliveryId)).size !== deliveries.length
  )
    throw new Error("Invalid change request");
  const request = { ...raw, deliveries, value } as ChangeRequest;
  return { request, digest: createHash("sha256").update(JSON.stringify(request)).digest("hex") };
}

export function strictlyReduces(field: string, before: unknown, after: unknown) {
  return (
    (field === "kill" && before === false && after === true) ||
    (field === "percentage" && percentage(before) && percentage(after) && after < before)
  );
}

export function doesNotExpand(field: string, before: unknown, after: unknown) {
  const next = readValue(field, after);
  const prior = readValue(field, before);
  if (next === undefined) return false;
  if (field === "flag")
    return (
      (typeof prior === "boolean" || before === undefined) && (next === false || prior === next)
    );
  if (field === "kill") return typeof prior === "boolean" && (next === true || prior === next);
  if (field === "percentage") return percentage(prior) && percentage(next) && next <= prior;
  if (!Array.isArray(next)) return false;
  const deny = field.startsWith("denied");
  if (before === undefined) return deny || field === "organizations";
  if (!Array.isArray(prior)) return false;
  const [a, b] = deny ? [prior, next] : [next, prior];
  return a.every((id) => b.some((item) => isDeepStrictEqual(id, item)));
}
