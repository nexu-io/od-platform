import { describe, expect, it } from "vitest";
import { parseApiArgs } from "./api-args.mjs";

describe("parseApiArgs", () => {
  it("reads the options, separate or with =", () => {
    expect(parseApiArgs([])).toEqual({ update: false, base: undefined, mergeBase: undefined });
    expect(parseApiArgs(["--update", "--base", "abc123"])).toEqual({
      update: true,
      base: "abc123",
      mergeBase: undefined,
    });
    expect(parseApiArgs(["--merge-base=origin/main"])).toEqual({
      update: false,
      base: undefined,
      mergeBase: "origin/main",
    });
  });

  // `--base` with nothing after it used to skip the base comparison and exit 0.
  it("rejects an option without its value instead of skipping the check", () => {
    expect(() => parseApiArgs(["--base"])).toThrow(/--base.*argument missing/);
    expect(() => parseApiArgs(["--merge-base"])).toThrow(/--merge-base.*argument missing/);
    expect(() => parseApiArgs(["--base", "--update"])).toThrow(/--base.*ambiguous/);
  });

  it("rejects an empty value", () => {
    expect(() => parseApiArgs(["--base", ""])).toThrow("--base needs a value");
    expect(() => parseApiArgs(["--merge-base= "])).toThrow("--merge-base needs a value");
  });

  it("rejects unknown options, positionals and both bases at once", () => {
    expect(() => parseApiArgs(["--bsae", "abc123"])).toThrow(/Unknown option '--bsae'/);
    expect(() => parseApiArgs(["abc123"])).toThrow(/Unexpected argument 'abc123'/);
    expect(() => parseApiArgs(["--base", "a", "--merge-base", "b"])).toThrow(
      "use --base or --merge-base, not both",
    );
  });
});
