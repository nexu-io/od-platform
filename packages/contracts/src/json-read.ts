/**
 * Reads a value that is to cross the host bridge into a fresh copy of JSON data, in one pass,
 * or says why it cannot cross. Internal: the package exports `isJsonSerializable()`
 * (`json.ts`), and `createHostBridge()` uses the copy itself.
 *
 * One pass, so what is checked is what crosses: each property is read once, through its
 * descriptor. A getter is refused, never called, and a proxy answers once per property; neither
 * can show the check one value and the copy another. The limits keep a hostile or broken value
 * from exhausting the stack or the host's time (docs/contract.md §1.3).
 */

/** JSON data; the same type as `JsonValue` in `json.ts`, which imports this module. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Most levels of arrays and objects inside each other; the outermost is level 1. */
const MAX_DEPTH = 64;
/** Longest JSON text, in UTF-16 code units: the length of `JSON.stringify(value)`. */
const MAX_LENGTH = 8 * 1024 * 1024;

type JsonRead = { ok: true; value: JsonValue } | { ok: false; problem: string };

class NotJson extends Error {}

/**
 * The value as JSON data, copied, or the first reason it is not: something `JSON.stringify`
 * drops or changes (functions, symbols, bigints, `undefined` array items, holes in arrays,
 * non-finite numbers, class instances, cycles), an accessor property, more than 64 levels of
 * nesting or more than 8 MiB of JSON text. `name` names the value in the problem (`params`).
 * Object properties set to `undefined` are left out, as JSON does. Never throws.
 */
export function readJson(value: unknown, name = "value"): JsonRead {
  const reader = new Reader(name);
  try {
    return { ok: true, value: reader.read(value, 0) };
  } catch (error) {
    if (error instanceof NotJson) return { ok: false, problem: error.message };
    // A proxy trap that throws, for example.
    return {
      ok: false,
      problem: `${reader.where()} could not be read (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

class Reader {
  private length = 0;
  private readonly ancestors = new Set<object>();
  private readonly path: (string | number)[] = [];
  private readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  where(): string {
    return this.path.reduce<string>(
      (at, key) =>
        typeof key === "number"
          ? `${at}[${key}]`
          : /^[A-Za-z_$][\w$]*$/.test(key)
            ? `${at}.${key}`
            : `${at}[${JSON.stringify(key)}]`,
      this.name,
    );
  }

  read(value: unknown, depth: number): JsonValue {
    switch (typeof value) {
      case "string":
        this.count(value.length + 2 > MAX_LENGTH ? value.length + 2 : JSON.stringify(value).length);
        return value;
      case "boolean":
        this.count(value ? 4 : 5);
        return value;
      case "number": {
        if (!Number.isFinite(value)) this.fail(`is ${String(value)}, which JSON has no number for`);
        // JSON writes -0 as 0.
        const number = value === 0 ? 0 : value;
        this.count(String(number).length);
        return number;
      }
      case "object":
        if (value === null) {
          this.count(4);
          return null;
        }
        break;
      default:
        this.fail(`is ${value === undefined ? "undefined" : `a ${typeof value}`}, not JSON data`);
    }
    if (depth + 1 > MAX_DEPTH) this.fail(`is nested more than ${MAX_DEPTH} levels deep`);
    if (this.ancestors.has(value)) this.fail("refers back to itself (a cycle)");
    this.ancestors.add(value);
    try {
      return Array.isArray(value)
        ? this.readArray(value, depth + 1)
        : this.readObject(value, depth + 1);
    } finally {
      this.ancestors.delete(value);
    }
  }

  private readArray(list: readonly unknown[], depth: number): JsonValue[] {
    const { length } = list;
    // Only a proxy can answer anything else; a length that is not one would poison the count.
    if (!Number.isSafeInteger(length) || length < 0)
      this.fail("has a length that is not a valid array length");
    // Brackets and commas first, so a huge array stops here.
    this.count(2 + Math.max(length - 1, 0));
    const copy: JsonValue[] = [];
    for (let index = 0; index < length; index += 1) {
      this.path.push(index);
      const descriptor = Object.getOwnPropertyDescriptor(list, index);
      if (!descriptor) this.fail("is a hole in a sparse array, which JSON writes as null");
      if (!("value" in descriptor)) this.fail("is a getter or setter; JSON data has none");
      if (descriptor.value === undefined) this.fail("is undefined, which JSON writes as null");
      copy.push(this.read(descriptor.value, depth));
      this.path.pop();
    }
    return copy;
  }

  private readObject(object: object, depth: number): { [key: string]: JsonValue } {
    const prototype: unknown = Object.getPrototypeOf(object);
    if (prototype !== Object.prototype && prototype !== null) {
      this.fail("is a class instance, not a plain object");
    }
    this.count(2);
    const copy: { [key: string]: JsonValue } = {};
    let written = 0;
    for (const key of Reflect.ownKeys(object)) {
      if (typeof key !== "string") continue;
      this.path.push(key);
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (descriptor?.enumerable) {
        if (!("value" in descriptor)) this.fail("is a getter or setter; JSON data has none");
        if (descriptor.value !== undefined) {
          // A comma before every member but the first, then `"key":`.
          this.count((written > 0 ? 1 : 0) + JSON.stringify(key).length + 1);
          // defineProperty, so a key named `__proto__` stays a key, as in `JSON.parse`.
          Object.defineProperty(copy, key, {
            value: this.read(descriptor.value, depth),
            enumerable: true,
            writable: true,
            configurable: true,
          });
          written += 1;
        }
      }
      this.path.pop();
    }
    return copy;
  }

  private count(characters: number): void {
    this.length += characters;
    // `!(… <= …)`: a count that is not a number is over the limit too.
    if (!(this.length <= MAX_LENGTH)) {
      this.path.length = 0;
      this.fail(`is more than ${MAX_LENGTH / 1024 / 1024} MiB of JSON text`);
    }
  }

  private fail(problem: string): never {
    throw new NotJson(`${this.where()} ${problem}`);
  }
}
