import { describe, expect, it } from "vitest";
import { isJsonSerializable } from "./json.ts";

/** `levels` objects nested in each other: `{ a: { a: … { a: null } } }`. */
function nested(levels: number): Record<string, unknown> {
  let value: Record<string, unknown> = { a: null };
  for (let level = 1; level < levels; level += 1) value = { a: value };
  return value;
}

/** An object with one getter, counting how often it is read. */
function withGetter(): { value: Record<string, unknown>; reads: () => number } {
  let reads = 0;
  const value = {
    get x() {
      reads += 1;
      return 1;
    },
  };
  return { value, reads: () => reads };
}

describe("isJsonSerializable: what JSON.stringify would change", () => {
  it("refuses holes in sparse arrays, which JSON turns into null", () => {
    const sparse = [1, 2, 3];
    sparse.length = 4;
    expect(isJsonSerializable(sparse)).toBe(false);
    const holes: unknown[] = [];
    holes.length = 2;
    expect(isJsonSerializable({ list: holes })).toBe(false);
    expect(isJsonSerializable([1, null, 3])).toBe(true);
  });

  it("refuses accessor properties without calling them", () => {
    const { value, reads } = withGetter();
    expect(isJsonSerializable(value)).toBe(false);
    expect(isJsonSerializable({ nested: value })).toBe(false);
    const list = [0];
    Object.defineProperty(list, 0, { get: () => 1, enumerable: true });
    expect(isJsonSerializable(list)).toBe(false);
    expect(reads()).toBe(0);
  });

  it("reads each property once, even through a proxy", () => {
    const reads = new Map<PropertyKey, number>();
    const count = (key: PropertyKey) => reads.set(key, (reads.get(key) ?? 0) + 1);
    const proxy = new Proxy(
      { a: 1, b: { c: "x" } },
      {
        get(target, key, receiver) {
          count(key);
          return Reflect.get(target, key, receiver);
        },
        getOwnPropertyDescriptor(target, key) {
          count(key);
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );
    expect(isJsonSerializable(proxy)).toBe(true);
    expect(Math.max(...reads.values())).toBe(1);
  });

  it("ignores properties that are not enumerable, as JSON does", () => {
    const value = { a: 1 };
    Object.defineProperty(value, "hidden", { get: () => () => {}, enumerable: false });
    expect(isJsonSerializable(value)).toBe(true);
  });
});

describe("isJsonSerializable: limits", () => {
  it("allows 64 levels of nesting and refuses 65", () => {
    expect(isJsonSerializable(nested(64))).toBe(true);
    expect(isJsonSerializable(nested(65))).toBe(false);
    let list: unknown[] = [];
    for (let level = 1; level < 65; level += 1) list = [list];
    expect(isJsonSerializable(list)).toBe(false);
  });

  it("refuses very deep values without overflowing the stack", () => {
    expect(() => isJsonSerializable(nested(100_000))).not.toThrow();
    expect(isJsonSerializable(nested(100_000))).toBe(false);
  });

  it("allows 8 MiB of JSON text and refuses one character more", () => {
    const limit = 8 * 1024 * 1024;
    // `{"s":"…"}` is the string plus 8 characters.
    expect(isJsonSerializable({ s: "x".repeat(limit - 8) })).toBe(true);
    expect(isJsonSerializable({ s: "x".repeat(limit - 7) })).toBe(false);
    // Escapes count as JSON writes them: `"\n"` is 4 characters.
    expect(isJsonSerializable({ s: "\n".repeat((limit - 8) / 2) })).toBe(true);
    expect(isJsonSerializable({ s: "\n".repeat((limit - 8) / 2 + 1) })).toBe(false);
  });

  it("keeps the size limit when an array proxy answers a length that is not one", () => {
    const big = "x".repeat(8 * 1024 * 1024);
    for (const length of [undefined, "abc", Number.NaN, -1, 1.5]) {
      const list = new Proxy([], {
        get: (target, key, receiver) =>
          key === "length" ? length : Reflect.get(target, key, receiver),
      });
      expect(isJsonSerializable({ list, big })).toBe(false);
      expect(isJsonSerializable([list])).toBe(false);
    }
  });

  it("counts every item of a large array, and stops early", () => {
    expect(isJsonSerializable(Array.from({ length: 4_200_000 }, () => 1))).toBe(false);
    const huge: unknown[] = [];
    huge.length = 2 ** 31;
    expect(isJsonSerializable(huge)).toBe(false);
  });
});
