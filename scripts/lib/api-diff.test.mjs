import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { apiOf, compareApis, splitStatements } from "./api-diff.mjs";

// The base mirrors what tsdown builds for `capabilities/chrome.ts` and `mount.ts`. Each
// experiment below edits it the way the review's API guard experiments (A–D) edited the
// source; every one of them must be reported as breaking.
const BASE = `/**
 * \`chrome@1\`: the shell frame and navigation.
 */
export type NavigateRequest = {
  /** Absolute in-app path, e.g. \`/explore\` or \`/settings/models\`. */
  to: string;
  replace?: boolean;
};
export type SettingsRequest = {
  section?: string;
  provider?: string;
  source?: string;
};
export type ChromeV1 = {
  methods: {
    navigate: { params: NavigateRequest; result: null };
    /** Goes back in app history. */
    back: { params: { fallback?: string }; result: null };
    openSettings: { params: SettingsRequest; result: null };
  };
  events: {
    leaveRequested: { reason: "navigate" | "unmount" | "close" };
  };
};
/** True for \`/\` and for \`/a/b\` style prefixes without a trailing slash. */
export declare function isBasePath(value: string): boolean;
export declare function storageKey(product: string, key: string): string;
`;

function edit(text, ...replacements) {
  let out = text;
  for (const [from, to] of replacements) {
    expect(out).toContain(from);
    out = out.replace(from, to);
  }
  return out;
}

const check = (after, before = BASE) => compareApis(apiOf(before), apiOf(after));

describe("compareApis: the review's API guard experiments", () => {
  it("A. an export that disappears is breaking", () => {
    const after = edit(BASE, ["export declare function isBasePath", "declare function isBasePath"]);
    expect(check(after).breaking).toEqual(["isBasePath: removed"]);
  });

  it("B. an optional field made required and a removed method are breaking", () => {
    const after = edit(
      BASE,
      ["  replace?: boolean;", "  replace: boolean;"],
      [
        "    /** Goes back in app history. */\n    back: { params: { fallback?: string }; result: null };\n",
        "",
      ],
    );
    expect(check(after).breaking).toEqual([
      "NavigateRequest.replace: changed (replace?:boolean → replace:boolean)",
      "ChromeV1.methods.back: removed",
    ]);
  });

  it("C. a required field added to an existing type is breaking", () => {
    const after = edit(BASE, ["  to: string;\n", "  to: string;\n  source: string;\n"]);
    expect(check(after).breaking).toEqual([
      "NavigateRequest.source: added as required (source:string); make it optional",
    ]);
  });

  it("D. a field moved to another type is breaking where it was removed", () => {
    const after = edit(
      BASE,
      ["  replace?: boolean;\n", ""],
      ["  source?: string;\n", "  source?: string;\n  replace?: boolean;\n"],
    );
    expect(check(after).breaking).toEqual(["NavigateRequest.replace: removed"]);
  });
});

describe("compareApis: additions pass", () => {
  it("accepts new exports, optional members at any depth and doc comment changes", () => {
    const after = edit(
      BASE,
      [
        "  replace?: boolean;\n",
        "  replace?: boolean;\n  /** New. */\n  state?: { from: string };\n",
      ],
      [
        "    openSettings: { params: SettingsRequest; result: null };\n",
        "    openSettings: { params: SettingsRequest; result: null };\n    openHelp?: { params: {}; result: null };\n",
      ],
      ["/** Goes back in app history. */", "/** Goes back; falls back to `/`. */"],
    );
    const result = check(`${after}export declare const LEAVE_GUARD_TIMEOUT_MS = 10000;\n`);
    expect(result).toEqual({ breaking: [], added: ["LEAVE_GUARD_TIMEOUT_MS"] });
  });

  it("accepts an optional trailing parameter but not a required one", () => {
    const optional = edit(BASE, [
      "key: string): string",
      "key: string, schemaVersion?: number): string",
    ]);
    expect(check(optional).breaking).toEqual([]);
    const required = edit(BASE, [
      "key: string): string",
      "key: string, schemaVersion: number): string",
    ]);
    expect(check(required).breaking).toEqual([
      "storageKey: required parameter added (schemaVersion:number)",
    ]);
  });

  it("rejects a changed union, return type or declaration kind", () => {
    const after = edit(
      BASE,
      ['"navigate" | "unmount" | "close"', '"navigate" | "unmount"'],
      ["key: string): string", "key: string): string | null"],
    );
    expect(check(after).breaking).toEqual([
      'ChromeV1.events.leaveRequested.reason: changed (reason:"navigate"|"unmount"|"close" → reason:"navigate"|"unmount")',
      "storageKey: signature changed",
    ]);
  });

  it("ignores formatting: one member per line, trailing commas, leading union bars", () => {
    const formatted = edit(
      BASE,
      [
        "export declare function storageKey(product: string, key: string): string;",
        "export declare function storageKey(\n  product: string,\n  key: string,\n): string;",
      ],
      [
        'reason: "navigate" | "unmount" | "close"',
        'reason:\n      | "navigate"\n      | "unmount"\n      | "close"',
      ],
    );
    expect(check(formatted)).toEqual({ breaking: [], added: [] });
  });
});

describe("apiOf", () => {
  it("resolves export lists, re-exports and local declarations", () => {
    const api =
      apiOf(`import { CapabilityId, CapabilityId as CapabilityId$1 } from "@open-design/contracts";
type Params<S> = S;
interface FakeHost { product: string; used(): CapabilityId$1[] }
export declare function createFakeHost(): FakeHost;
export type { CapabilityId, FakeHost };
`);
    expect([...api.keys()].toSorted()).toEqual([
      "(local) Params",
      "CapabilityId",
      "FakeHost",
      "createFakeHost",
    ]);
    expect(api.get("CapabilityId")).toEqual([
      're-export CapabilityId from "@open-design/contracts"',
    ]);
    expect(api.get("FakeHost")).toEqual([
      "interface FakeHost{product:string;used():CapabilityId[]}",
    ]);
  });

  it("splits statements without being fooled by strings, templates and comments", () => {
    const statements = splitStatements(`/** a; b */
export type CapabilityId = \`\${string}@\${number}\`;
export declare const PATTERN = "^[a-z];{}$";
export interface Handle { unmount(): void }
export interface RouteMatch<R extends { path: string }> { route: R }
export declare function f(cb: (x: string) => void): Array<{ a: 1 }>;
export type Next = { a: 1 };`);
    expect(statements.map((statement) => statement.name)).toEqual([
      "CapabilityId",
      "PATTERN",
      "Handle",
      "RouteMatch",
      "f",
      "Next",
    ]);
    expect(statements[0]?.text.startsWith("/** a; b */")).toBe(true);
  });
});

describe("the committed API snapshots", () => {
  const dirs = ["packages/contracts/api", "packages/shell-sdk/api"];
  const files = dirs.flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".api.d.ts"))
      .map((name) => join(dir, name)),
  );

  it.each(files)("%s parses into declarations only", (file) => {
    const statements = splitStatements(readFileSync(file, "utf8"));
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((statement) => statement.kind === "other")).toEqual([]);
    const api = apiOf(readFileSync(file, "utf8"));
    expect(compareApis(api, api)).toEqual({ breaking: [], added: [] });
  });
});
