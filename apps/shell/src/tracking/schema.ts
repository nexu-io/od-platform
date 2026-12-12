import { isPlainObject } from "@opendesignai/contracts";

const name = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,127}$/u;
const reserved = new Set([
  "product",
  "entrypoint",
  "runtime",
  "client_type",
  "capture_source",
  "event_schema_version",
  "device_timezone",
  "utc_offset_minutes",
  "event_id",
  "occurred_at",
  "device_id",
  "anonymous_id",
  "user_id",
  "constructor",
  "prototype",
]);

export type Properties = Record<string, string | number | boolean>;

export function validName(value: unknown): value is string {
  return typeof value === "string" && name.test(value);
}

export function validProperty(value: unknown): value is Properties[string] {
  return (
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" &&
      value.length <= 512 &&
      !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
  );
}

export function validProperties(properties: unknown): properties is Properties {
  return (
    isPlainObject(properties) &&
    Object.keys(properties).length <= 64 &&
    Object.entries(properties).every(
      ([key, value]) => validName(key) && !reserved.has(key) && validProperty(value),
    )
  );
}
