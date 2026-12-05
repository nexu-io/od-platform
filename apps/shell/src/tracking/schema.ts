import { isPlainObject } from "@opendesignai/contracts";
import snapshot from "../../../../registry/tracking/motion-studio.jsonl?raw";
import source from "../../../../registry/tracking/motion-source.json" with { type: "json" };

type Rule =
  | "project_id"
  | "uuid"
  | "code"
  | "slug"
  | "text"
  | "timestamp"
  | "boolean"
  | "integer"
  | readonly string[]
  | { min: number; max: number };
type EventSpec = { fields: Record<string, Rule>; required: readonly string[] };

export const studioEvents = new Map<string, EventSpec>(
  snapshot
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as [string, EventSpec]),
);

const cloudEvents = new Set(source.cloudEvents);
const blockedAreas = new Set(source.blockedSurfaceAreas);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const code = /^[A-Za-z0-9_.-]{1,128}$/;
const slug = /^(?=.{1,64}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

export type Properties = Record<string, string | number | boolean>;

export function validProperties(event: string, properties: unknown): properties is Properties {
  const spec = studioEvents.get(event);
  return (
    spec !== undefined &&
    isPlainObject(properties) &&
    spec.required.every((key) => Object.hasOwn(properties, key)) &&
    Object.entries(properties).every(
      ([key, value]) => Object.hasOwn(spec.fields, key) && validField(spec.fields[key], value),
    )
  );
}

export function allowedInCloud(event: string, properties: Properties): boolean {
  return (
    cloudEvents.has(event) &&
    !(event === "surface_view" && blockedAreas.has(String(properties.area)))
  );
}

function validField(rule: Rule | undefined, value: unknown): boolean {
  if (rule === undefined) return false;
  if (typeof rule === "object") {
    if ("min" in rule) {
      return typeof value === "number" && value >= rule.min && value <= rule.max;
    }
    return typeof value === "string" && rule.includes(value);
  }
  if (rule === "boolean") return typeof value === "boolean";
  if (rule === "integer") {
    return (
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 86_400_000
    );
  }
  if (typeof value !== "string") return false;
  switch (rule) {
    case "project_id":
      return value === "project" || uuid.test(value);
    case "uuid":
      return uuid.test(value);
    case "slug":
      return slug.test(value);
    case "text":
      return (
        value.length >= 1 &&
        value.length <= 100 &&
        value === value.trim() &&
        !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      );
    case "timestamp":
      return (
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value))
      );
    default:
      return code.test(value);
  }
}
