/**
 * Everything that crosses the host bridge must survive `JSON.stringify` unchanged, so the
 * same product works when composed at build time, loaded through module federation, or
 * run in an iframe behind `postMessage`.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/**
 * True when `value` is JSON data: plain objects, arrays, strings, finite numbers, booleans
 * and null. Object properties set to `undefined` are allowed (JSON drops them); functions,
 * symbols, bigints, class instances, `undefined` array items and cycles are not.
 */
export function isJsonSerializable(value: unknown): boolean {
  return checkJson(value, new Set<object>());
}

function checkJson(value: unknown, ancestors: Set<object>): boolean {
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object":
      break;
    default:
      return false;
  }
  const object = value as object;
  if (ancestors.has(object)) return false;
  ancestors.add(object);
  try {
    if (Array.isArray(object)) {
      return object.every((item) => item !== undefined && checkJson(item, ancestors));
    }
    if (!isPlainObject(object)) return false;
    return Object.values(object).every((item) => item === undefined || checkJson(item, ancestors));
  } finally {
    ancestors.delete(object);
  }
}

/** A plain object: created by a literal, `Object.create(null)` or `JSON.parse`. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** A deep copy of JSON data, as it would arrive across a boundary; `undefined` becomes null. */
export function cloneJson(value: unknown): JsonValue {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as JsonValue);
}
