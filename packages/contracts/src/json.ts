import { readJson } from "./json-read.ts";

/**
 * Everything that crosses the host bridge must survive `JSON.stringify` unchanged, so the
 * same product works when composed at build time, loaded through module federation, or
 * run in an iframe behind `postMessage`.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/**
 * True when `value` is JSON data that `JSON.stringify` keeps as it is: plain objects, arrays
 * without holes, strings, finite numbers, booleans and null. Object properties set to
 * `undefined` are allowed (JSON drops them); functions, symbols, bigints, class instances,
 * `undefined` array items, holes in arrays, accessor properties (getters are never called) and
 * cycles are not. At most 64 levels of arrays and objects inside each other, and at most 8 MiB
 * of JSON text (`JSON.stringify(value).length` ≤ 8,388,608); the host bridge enforces the same
 * (docs/contract.md §1.3).
 */
export function isJsonSerializable(value: unknown): boolean {
  return readJson(value).ok;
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
