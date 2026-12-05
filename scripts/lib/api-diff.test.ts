import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WIDENABLE_UNIONS, apiOf, compareApis, splitStatements } from "./api-diff.ts";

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

function edit(text: string, ...replacements: [string, string][]) {
  let out = text;
  for (const [from, to] of replacements) {
    expect(out).toContain(from);
    out = out.replace(from, to);
  }
  return out;
}

const check = (after: string, before = BASE, entry = "@opendesignai/contracts") =>
  compareApis(apiOf(before), apiOf(after), entry);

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
    expect(result).toEqual({ breaking: [], added: ["LEAVE_GUARD_TIMEOUT_MS"], widened: [] });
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
    const restTuple = edit(BASE, [
      "key: string): string",
      "key: string, ...extra: [schemaVersion: number]): string",
    ]);
    expect(check(restTuple).breaking).toEqual([
      "storageKey: required parameter added (...extra:[schemaVersion:number])",
    ]);
    const restArray = edit(BASE, [
      "key: string): string",
      "key: string, ...extra: number[]): string",
    ]);
    expect(check(restArray).breaking).toEqual([]);
    // A union is no array type, even when it ends in one: `[schemaVersion: number]` requires
    // an argument, and a function type taking fewer parameters no longer fits.
    const restUnion = edit(BASE, [
      "key: string): string",
      "key: string, ...extra: [schemaVersion: number] | number[]): string",
    ]);
    expect(check(restUnion).breaking).toEqual([
      "storageKey: required parameter added (...extra:[schemaVersion:number]|number[])",
    ]);
  });

  it("rejects a changed union, return type or declaration kind", () => {
    const after = edit(
      BASE,
      ['"navigate" | "unmount" | "close"', '"navigate" | "unmount"'],
      ["key: string): string", "key: string): string | null"],
    );
    expect(check(after).breaking).toEqual([
      'ChromeV1.events.leaveRequested.reason: changed (reason:"close"|"navigate"|"unmount" → reason:"navigate"|"unmount")',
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
    expect(check(formatted)).toEqual({ breaking: [], added: [], widened: [] });
  });
});

describe("compareApis: capability registry keys", () => {
  const before = `export type CapabilityRegistry = {
  "chrome@1": { enabled: boolean };
  "session@1": SessionV1;
};`;
  const after = edit(before, [
    '  "session@1": SessionV1;',
    '  "session@1": SessionV1;\n  "chrome@2": ChromeV2;',
  ]);
  const required = '"chrome@2": added as required ("chrome@2":ChromeV2); make it optional';

  it("accepts a new required key in the contracts capability registry", () => {
    expect(check(after, before).breaking).toEqual([]);
  });

  it("rejects a new required key in another type in the contracts entry point", () => {
    expect(
      check(
        after.replace("CapabilityRegistry", "OtherRegistry"),
        before.replace("CapabilityRegistry", "OtherRegistry"),
      ).breaking,
    ).toEqual([`OtherRegistry.${required}`]);
  });

  it("rejects a new required key in a same-named type in another entry point", () => {
    expect(check(after, before, "@opendesignai/contracts/testing").breaking).toEqual([
      `CapabilityRegistry.${required}`,
    ]);
  });

  it("still rejects breaking edits to existing capability registry keys", () => {
    const changed = edit(
      after,
      ["enabled: boolean", "enabled: boolean; mode: string"],
      ['  "session@1": SessionV1;\n', ""],
    );
    expect(check(changed, before).breaking).toEqual([
      'CapabilityRegistry."chrome@1".mode: added as required (mode:string); make it optional',
      'CapabilityRegistry."session@1": removed',
    ]);
  });
});

// Unions as tsdown builds them from `bridge.ts`, `mount.ts`, `negotiate.ts` and the capabilities.
const UNIONS = `export type HostErrorCode =
  | "UNSUPPORTED"
  | "INVALID_PARAMS"
  | "INTERNAL_ERROR"
  | "QUOTA_EXCEEDED";
export type RuntimeMode = "web" | "desktop" | "embedded";
export type SessionState = "signed-in" | "signed-out" | "reauth-required" | "unavailable";
export type NegotiationOutcome = "load" | "invalid-manifest" | "unsupported-spec-version";
export type ModelCatalog = {
  status: "ready" | "empty" | "auth-required" | "unavailable";
  defaults: Record<string, string>;
};
export declare function listModels(kind?: "image" | "video"): Promise<ModelCatalog | null>;
`;

const checkUnions = (after: string) => check(after, UNIONS);

describe("compareApis: unions", () => {
  it("passes a new HostErrorCode member: products treat unknown codes as INTERNAL_ERROR", () => {
    const after = edit(UNIONS, [
      '  | "QUOTA_EXCEEDED";',
      '  | "QUOTA_EXCEEDED"\n  | "RATE_LIMITED";',
    ]);
    expect(checkUnions(after)).toEqual({
      breaking: [],
      added: [],
      widened: [
        'HostErrorCode: members added ("RATE_LIMITED"); products treat unknown members as "INTERNAL_ERROR"',
      ],
    });
  });

  it("passes new members of the other open unions, RuntimeMode and SessionState", () => {
    const after = edit(
      UNIONS,
      ['"web" | "desktop" | "embedded"', '"web" | "desktop" | "embedded" | "kiosk"'],
      ['| "unavailable";\nexport type Neg', '| "unavailable" | "suspended";\nexport type Neg'],
    );
    expect(checkUnions(after).breaking).toEqual([]);
    expect(checkUnions(after).widened).toHaveLength(2);
    expect([...WIDENABLE_UNIONS.get("@opendesignai/contracts")!.keys()]).toEqual([
      "HostErrorCode",
      "RuntimeMode",
      "SessionState",
    ]);
    expect([...WIDENABLE_UNIONS.get("@opendesignai/contracts/testing")!.keys()]).toEqual([
      "CheckId",
    ]);
  });

  it("rejects widening a same-named union in another entry point", () => {
    const after = edit(UNIONS, [
      '"web" | "desktop" | "embedded"',
      '"web" | "desktop" | "embedded" | "kiosk"',
    ]);
    expect(check(after, UNIONS, "@opendesignai/contracts/testing")).toEqual({
      breaking: ["RuntimeMode: declaration changed"],
      added: [],
      widened: [],
    });
  });

  it("passes a union whose members only changed order, at any depth", () => {
    const after = edit(
      UNIONS,
      ['  | "UNSUPPORTED"\n  | "INVALID_PARAMS"', '  | "INVALID_PARAMS"\n  | "UNSUPPORTED"'],
      ['"web" | "desktop" | "embedded"', '"embedded" | "web" | "desktop"'],
      ['"load" | "invalid-manifest"', '"invalid-manifest" | "load"'],
      ['"ready" | "empty" | "auth-required"', '"auth-required" | "ready" | "empty"'],
      ['"image" | "video"', '"video" | "image"'],
      ["ModelCatalog | null", "null | ModelCatalog"],
    );
    expect(checkUnions(after)).toEqual({ breaking: [], added: [], widened: [] });
    const reordered = edit(BASE, [
      '"navigate" | "unmount" | "close"',
      '"close" | "unmount" | "navigate"',
    ]);
    expect(check(reordered)).toEqual({ breaking: [], added: [], widened: [] });
  });

  it("rejects widening a union that is not open, at the top level or inside a type", () => {
    const after = edit(
      UNIONS,
      ['"unsupported-spec-version";', '"unsupported-spec-version" | "unsupported-mount-version";'],
      ['"ready" | "empty"', '"ready" | "loading" | "empty"'],
    );
    expect(checkUnions(after)).toEqual({
      breaking: [
        "NegotiationOutcome: declaration changed",
        'ModelCatalog.status: changed (status:"auth-required"|"empty"|"ready"|"unavailable" → status:"auth-required"|"empty"|"loading"|"ready"|"unavailable")',
      ],
      added: [],
      widened: [],
    });
  });

  it("rejects a removed member, from an open union too", () => {
    const after = edit(
      UNIONS,
      ['  | "INTERNAL_ERROR"\n', ""],
      ['"web" | "desktop" | "embedded"', '"web" | "desktop" | "kiosk"'],
      ['"load" | "invalid-manifest" | ', '"load" | '],
    );
    expect(checkUnions(after).breaking).toEqual([
      'HostErrorCode: members removed ("INTERNAL_ERROR")',
      'RuntimeMode: members removed ("embedded")',
      "NegotiationOutcome: declaration changed",
    ]);
  });
});

// Arrays of object literals in an object type, like `PublicRegistry.products` in the contracts,
// and the same element types where the guard compares them as written: the parameters and
// return type of a function or method, and a function type.
const ARRAYS = `export type Registry = {
  products: { name: string; title?: string }[];
  links: Array<{ href: string }>;
  pinned: readonly { slot: number }[];
  frozen: ReadonlyArray<{ key: string }>;
  groups: { label: string; items: { id: string }[] }[];
  grid: { x: number }[][];
  catalog: { entries: { sku: string }[] };
  tags: string[];
  refs: ProductRef[];
  mixed: Array<{ m: string }>[];
  maybe: { tag: string }[] | null;
};
export type ProductRef = { ref: string };
export declare function register(entries: { name: string }[]): void;
export declare function listProducts(): { name: string }[];
export interface Host {
  add(items: Array<{ name: string }>): void;
  onChange: (products: readonly { name: string }[]) => void;
}
`;

/**
 * One edit of `ARRAYS` per row, and what the guard must report: `breaking` names the member
 * (`about`); a row without it must pass as an addition.
 */
type ArrayCase = { title: string; edits: [string, string][]; breaking?: unknown[] };

/** Matches a report about the member at `path` (`Name.member`) or about something inside it. */
function about(path: string): unknown {
  return expect.stringMatching(new RegExp(`^${path.replace(/[.[\]]/g, "\\$&")}[:.[]`));
}

/**
 * Rows that change only the element type of an array property: the new rules apply.
 */
const ELEMENT_CASES: Record<string, ArrayCase[]> = {
  "an element gains an optional member: an addition": [
    {
      title: "{ … }[]",
      edits: [["title?: string }[]", "title?: string; features?: Record<string, boolean> }[]"]],
    },
    { title: "Array<{ … }>", edits: [["{ href: string }", "{ href: string; rel?: string }"]] },
    {
      title: "readonly { … }[]",
      edits: [["{ slot: number }", "{ slot: number; label?: string }"]],
    },
    {
      title: "ReadonlyArray<{ … }>",
      edits: [["{ key: string }", "{ key: string; label?: string }"]],
    },
    {
      title: "an array in an array's element",
      edits: [["{ id: string }", "{ id: string; label?: string }"]],
    },
    {
      title: "an array of arrays",
      edits: [["{ x: number }[][]", "{ x: number; y?: number }[][]"]],
    },
    {
      title: "an array in an object literal",
      edits: [["{ sku: string }", "{ sku: string; label?: string }"]],
    },
    { title: "Array<{ … }>[]", edits: [["{ m: string }", "{ m: string; label?: string }"]] },
  ],
  "an element gains a required member: breaking": [
    {
      title: "{ … }[]",
      edits: [["title?: string }[]", "title?: string; features: Record<string, boolean> }[]"]],
      breaking: [about("Registry.products")],
    },
    {
      title: "Array<{ … }>",
      edits: [["{ href: string }", "{ href: string; rel: string }"]],
      breaking: [about("Registry.links")],
    },
    {
      title: "readonly { … }[]",
      edits: [["{ slot: number }", "{ slot: number; label: string }"]],
      breaking: [about("Registry.pinned")],
    },
    {
      title: "ReadonlyArray<{ … }>",
      edits: [["{ key: string }", "{ key: string; label: string }"]],
      breaking: [about("Registry.frozen")],
    },
    {
      title: "an array in an array's element",
      edits: [["{ id: string }", "{ id: string; label: string }"]],
      breaking: [about("Registry.groups")],
    },
    {
      title: "an array of arrays",
      edits: [["{ x: number }[][]", "{ x: number; y: number }[][]"]],
      breaking: [about("Registry.grid")],
    },
    {
      title: "Array<{ … }>[]",
      edits: [["{ m: string }", "{ m: string; label: string }"]],
      breaking: [about("Registry.mixed")],
    },
  ],
  "an element loses a member: breaking": [
    {
      title: "{ … }[]",
      edits: [["; title?: string }[]", " }[]"]],
      breaking: [about("Registry.products")],
    },
    {
      title: "ReadonlyArray<{ … }>",
      edits: [["ReadonlyArray<{ key: string }>", "ReadonlyArray<{}>"]],
      breaking: [about("Registry.frozen")],
    },
    {
      title: "the element of an array that holds an array",
      edits: [["{ label: string; items:", "{ items:"]],
      breaking: [about("Registry.groups")],
    },
  ],
  "an element member changes its type: breaking": [
    {
      title: "{ … }[]",
      edits: [["{ name: string; title?:", "{ name: number; title?:"]],
      breaking: [about("Registry.products")],
    },
    {
      title: "{ … }[], optional becoming required",
      edits: [["title?: string }[]", "title: string }[]"]],
      breaking: [about("Registry.products")],
    },
    {
      title: "{ … }[], required becoming optional",
      edits: [["{ name: string; title?:", "{ name?: string; title?:"]],
      breaking: [about("Registry.products")],
    },
    {
      title: "Array<{ … }>, a member becoming readonly",
      edits: [["{ href: string }", "{ readonly href: string }"]],
      breaking: [about("Registry.links")],
    },
    {
      title: "Array<{ … }>",
      edits: [["{ href: string }", "{ href: string | URL }"]],
      breaking: [about("Registry.links")],
    },
    {
      title: "an array in an object literal",
      edits: [["{ sku: string }", "{ sku: number }"]],
      breaking: [about("Registry.catalog")],
    },
    {
      title: "an array of arrays",
      edits: [["{ x: number }[][]", "{ x: string }[][]"]],
      breaking: [about("Registry.grid")],
    },
  ],
};

/**
 * Rows the new rules leave alone: the guard reports them as it did before.
 */
const UNCHANGED_CASES: Record<string, ArrayCase[]> = {
  "the array itself changes: breaking": [
    {
      title: "{ … }[] becoming readonly, with an optional member added",
      edits: [
        ["products: {", "products: readonly {"],
        ["title?: string }[]", "title?: string; a?: 1 }[]"],
      ],
      breaking: [about("Registry.products")],
    },
    {
      title: "Array<{ … }> written as { … }[]",
      edits: [["links: Array<{ href: string }>", "links: { href: string }[]"]],
      breaking: [about("Registry.links")],
    },
    {
      title: "an array becoming nullable",
      edits: [["{ x: number }[][]", "{ x: number }[][] | null"]],
      breaking: [about("Registry.grid")],
    },
    {
      title: "readonly { … }[] becoming mutable",
      edits: [["pinned: readonly {", "pinned: {"]],
      breaking: [about("Registry.pinned")],
    },
    {
      title: "ReadonlyArray<{ … }> becoming Array<{ … }>",
      edits: [["frozen: ReadonlyArray<", "frozen: Array<"]],
      breaking: [about("Registry.frozen")],
    },
    {
      title: "an array becoming its element",
      edits: [["entries: { sku: string }[]", "entries: { sku: string }"]],
      breaking: [about("Registry.catalog")],
    },
    {
      title: "an element becoming a named type",
      edits: [["links: Array<{ href: string }>", "links: Array<ProductRef>"]],
      breaking: [about("Registry.links")],
    },
  ],
  "an array in a union gains an optional element member: compared as written": [
    {
      title: "{ … }[] | null",
      edits: [["{ tag: string }[] | null", "{ tag: string; label?: string }[] | null"]],
      breaking: [about("Registry.maybe")],
    },
  ],
  "the element is a named or primitive type: as before": [
    {
      title: "ProductRef[] with another element type",
      edits: [["refs: ProductRef[]", "refs: (ProductRef | null)[]"]],
      breaking: [about("Registry.refs")],
    },
    {
      title: "string[] with another element type",
      edits: [["tags: string[]", "tags: (string | number)[]"]],
      breaking: [about("Registry.tags")],
    },
    {
      title: "ProductRef gaining an optional member, judged on its own declaration",
      edits: [["{ ref: string }", "{ ref: string; title?: string }"]],
    },
    {
      title: "ProductRef gaining a required member, judged on its own declaration",
      edits: [["{ ref: string }", "{ ref: string; title: string }"]],
      breaking: [about("ProductRef")],
    },
  ],
  "an array in an input position gains an optional element member: compared as written": [
    {
      title: "a function parameter",
      edits: [["entries: { name: string }[]", "entries: { name: string; title?: string }[]"]],
      breaking: [about("register")],
    },
    {
      title: "a method parameter",
      edits: [["Array<{ name: string }>): void", "Array<{ name: string; title?: string }>): void"]],
      breaking: [about("Host.add")],
    },
    {
      title: "a parameter of a function type",
      edits: [
        ["readonly { name: string }[]) =>", "readonly { name: string; title?: string }[]) =>"],
      ],
      breaking: [about("Host.onChange")],
    },
    {
      title: "a function's return type, too",
      edits: [
        [
          "listProducts(): { name: string }[]",
          "listProducts(): { name: string; title?: string }[]",
        ],
      ],
      breaking: [about("listProducts")],
    },
  ],
};

describe.each([...Object.entries(ELEMENT_CASES), ...Object.entries(UNCHANGED_CASES)])(
  "compareApis: arrays of object literals, %s",
  (_group, cases) => {
    it.each(cases)("$title", ({ edits, breaking = [] }) => {
      expect(check(edit(ARRAYS, ...edits), ARRAYS)).toEqual({ breaking, added: [], widened: [] });
    });
  },
);

// Interface methods and properties of function type, next to a plain function: a new optional
// trailing parameter is an addition for all of them alike. Function types elsewhere (in a union,
// as an array element, as a parameter) and class members stay compared as written.
const SIGNATURES = `export interface Host {
  add(items: string[]): void;
  remove?(id: string): boolean;
  pick<T>(list: T[]): T;
  readonly onChange: (products: readonly string[]) => void;
  later: ((id: string) => void) | null;
  callbacks: ((id: string) => void)[];
  watch(listener: (id: string) => void): () => void;
  get size(): number;
  nested: { run(id: string): void; stop: (id: string) => void };
  handlers: { run: (id: string) => void }[];
  make: new (id: string) => Host;
}
export type Bridge = {
  invoke: <T = unknown>(capability: string, method: string) => Promise<T>;
  subscribe(capability: string, event: string): () => void;
};
export declare class Store {
  get(key: string): string;
}
export declare function storageKey(product: string, key: string): string;
`;

/**
 * One edit of \`SIGNATURES\` per row, as in the array tables: \`breaking\` names the member; a row
 * without it must pass as an addition.
 */
const SIGNATURE_CASES: Record<string, ArrayCase[]> = {
  "a new optional trailing parameter: an addition, as for a function": [
    {
      title: "a plain function (unchanged rule)",
      edits: [
        [
          "product: string, key: string): string",
          "product: string, key: string, v?: number): string",
        ],
      ],
    },
    {
      title: "an interface method",
      edits: [["add(items: string[]): void", "add(items: string[], at?: number): void"]],
    },
    {
      title: "an optional interface method",
      edits: [["remove?(id: string): boolean", "remove?(id: string, force?: boolean): boolean"]],
    },
    {
      title: "a generic interface method",
      edits: [["pick<T>(list: T[]): T", "pick<T>(list: T[], fallback?: T): T"]],
    },
    {
      title: "a method of a type literal",
      edits: [["event: string): () => void", "event: string, once?: boolean): () => void"]],
    },
    {
      title: "a property of function type",
      edits: [["readonly string[]) => void", "readonly string[], reason?: string) => void"]],
    },
    {
      title: "a generic property of function type",
      edits: [
        [
          "method: string) => Promise<T>",
          "method: string, params?: Record<string, unknown>) => Promise<T>",
        ],
      ],
    },
    {
      title: "a rest parameter",
      edits: [["add(items: string[]): void", "add(items: string[], ...more: string[][]): void"]],
    },
    {
      title: "two optional parameters at once",
      edits: [["add(items: string[]): void", "add(items: string[], a?: number, b?: string): void"]],
    },
    {
      title: "a method of an object literal property",
      edits: [["run(id: string): void;", "run(id: string, force?: boolean): void;"]],
    },
    {
      title: "a property of function type in an object literal property",
      edits: [["stop: (id: string) => void }", "stop: (id: string, force?: boolean) => void }"]],
    },
    {
      title: "a property of function type in an array element",
      edits: [["run: (id: string) => void }[]", "run: (id: string, force?: boolean) => void }[]"]],
    },
  ],
  "anything else that changes a method or a property of function type: breaking": [
    {
      title: "a new required parameter of a method",
      edits: [["add(items: string[]): void", "add(items: string[], at: number): void"]],
      breaking: ["Host.add: required parameter added (at:number)"],
    },
    {
      title: "a new required parameter of a property of function type",
      edits: [["readonly string[]) => void", "readonly string[], reason: string) => void"]],
      breaking: ["Host.onChange: required parameter added (reason:string)"],
    },
    {
      title: "an optional and then a required parameter",
      edits: [["add(items: string[]): void", "add(items: string[], a?: number, b: string): void"]],
      breaking: ["Host.add: required parameter added (b:string)"],
    },
    {
      title: "a rest parameter of a tuple type, which requires an argument (method)",
      edits: [["add(items: string[]): void", "add(items: string[], ...more: [at: number]): void"]],
      breaking: ["Host.add: required parameter added (...more:[at:number])"],
    },
    {
      title:
        "a rest parameter of a tuple type, which requires an argument (property of function type)",
      edits: [
        [
          "readonly string[]) => void",
          "readonly string[], ...rest: [string, ...number[]]) => void",
        ],
      ],
      breaking: ["Host.onChange: required parameter added (...rest:[string,...number[]])"],
    },
    {
      title: "a parameter of a method changes its type",
      edits: [["add(items: string[]): void", "add(items: number[]): void"]],
      breaking: ["Host.add: parameter 1 changed"],
    },
    {
      title: "a parameter of a property of function type changes its type",
      edits: [["(products: readonly string[]) =>", "(products: string[]) =>"]],
      breaking: ["Host.onChange: parameter 1 changed"],
    },
    {
      title: "a parameter becomes optional",
      edits: [["add(items: string[]): void", "add(items?: string[]): void"]],
      breaking: ["Host.add: parameter 1 changed"],
    },
    {
      title: "a parameter is removed",
      edits: [["remove?(id: string): boolean", "remove?(): boolean"]],
      breaking: ["Host.remove: parameter 1 changed"],
    },
    {
      title: "a parameter is renamed",
      edits: [["add(items: string[]): void", "add(list: string[]): void"]],
      breaking: ["Host.add: parameter 1 changed"],
    },
    {
      title: "the return type changes",
      edits: [["remove?(id: string): boolean", "remove?(id: string, force?: boolean): void"]],
      breaking: ["Host.remove: signature changed"],
    },
    {
      title: "the return type of a property of function type changes",
      edits: [["readonly string[]) => void", "readonly string[], reason?: string) => boolean"]],
      breaking: ["Host.onChange: signature changed"],
    },
    {
      title: "the type parameters change",
      edits: [["<T = unknown>(capability", "<T = string>(capability"]],
      breaking: ["Bridge.invoke: signature changed"],
    },
    {
      title: "a method becomes optional",
      edits: [["add(items: string[]): void", "add?(items: string[], at?: number): void"]],
      breaking: [about("Host.add")],
    },
    {
      title: "an optional method becomes required",
      edits: [["remove?(id: string)", "remove(id: string)"]],
      breaking: [about("Host.remove")],
    },
    {
      title: "a property of function type loses readonly",
      edits: [["readonly onChange:", "onChange:"]],
      breaking: [about("Host.onChange")],
    },
    {
      title: "a method becomes a property of function type",
      edits: [["add(items: string[]): void", "add: (items: string[], at?: number) => void"]],
      breaking: [about("Host.add")],
    },
  ],
  "a new optional parameter elsewhere: compared as written, as before": [
    {
      title: "a function type in a union",
      edits: [["((id: string) => void) | null", "((id: string, force?: boolean) => void) | null"]],
      breaking: [about("Host.later")],
    },
    {
      title: "a function type as an array element",
      edits: [["((id: string) => void)[]", "((id: string, force?: boolean) => void)[]"]],
      breaking: [about("Host.callbacks")],
    },
    {
      title: "a function type as a parameter",
      edits: [
        ["(listener: (id: string) => void)", "(listener: (id: string, at?: number) => void)"],
      ],
      breaking: ["Host.watch: parameter 1 changed"],
    },
    {
      title: "a function type as a return type",
      edits: [["void): () => void;\n  get", "void): (all?: boolean) => void;\n  get"]],
      breaking: ["Host.watch: signature changed"],
    },
    {
      title: "a construct signature",
      edits: [["new (id: string) => Host", "new (id: string, at?: number) => Host"]],
      breaking: [about("Host.make")],
    },
    {
      title: "a getter",
      edits: [["get size(): number", "get size(): number | null"]],
      breaking: [about("Host.size")],
    },
    {
      title: "a class method",
      edits: [["get(key: string): string;", "get(key: string, area?: string): string;"]],
      breaking: [about("Store.get")],
    },
  ],
};

describe.each(Object.entries(SIGNATURE_CASES))(
  "compareApis: interface methods and properties of function type, %s",
  (_group, cases) => {
    it.each(cases)("$title", ({ edits, breaking = [] }) => {
      expect(check(edit(SIGNATURES, ...edits), SIGNATURES)).toEqual({
        breaking,
        added: [],
        widened: [],
      });
    });
  },
);

describe("compareApis: reports inside arrays", () => {
  it("names the member of the element that breaks, through nested arrays", () => {
    const after = edit(
      ARRAYS,
      [
        "{ name: string; title?: string }[]",
        "{ name: number; features: Record<string, boolean> }[]",
      ],
      ["{ id: string }", "{ id: string; kind: string }"],
      ["{ x: number }[][]", "{ x: string }[][]"],
    );
    expect(check(after, ARRAYS).breaking).toEqual([
      "Registry.products[].name: changed (name:string → name:number)",
      "Registry.products[].title: removed",
      "Registry.products[].features: added as required (features:Record<string,boolean>); make it optional",
      "Registry.groups[].items[].kind: added as required (kind:string); make it optional",
      "Registry.grid[][].x: changed (x:number → x:string)",
    ]);
  });

  it("follows the parentheses an array of readonly arrays needs", () => {
    const before = "export type Grid = { rows: (readonly { x: number }[])[] };";
    const optional = "export type Grid = { rows: (readonly { x: number; y?: number }[])[] };";
    const required = "export type Grid = { rows: (readonly { x: number; y: number }[])[] };";
    expect(check(optional, before).breaking).toEqual([]);
    expect(check(required, before).breaking).toEqual([
      "Grid.rows[][].y: added as required (y:number); make it optional",
    ]);
  });
});

describe("apiOf", () => {
  it("resolves export lists, re-exports and local declarations", () => {
    const api =
      apiOf(`import { CapabilityId, CapabilityId as CapabilityId$1 } from "@opendesignai/contracts";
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
      're-export CapabilityId from "@opendesignai/contracts"',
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
  const dirs = ["packages/contracts/api", "packages/shell-sdk/api"] as const;
  const files = dirs.flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".api.d.ts"))
      .map((name) => join(dir, name)),
  );

  it.each(files)("%s parses into declarations only", (file) => {
    const text = readFileSync(file, "utf8");
    const statements = splitStatements(text);
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((statement) => statement.kind === "other")).toEqual([]);
    const api = apiOf(text);
    const entry = /^\/\/ API snapshot of (\S+)/.exec(text)?.[1] ?? "";
    expect(compareApis(api, api, entry)).toEqual({ breaking: [], added: [], widened: [] });
  });

  it("passes a new CheckId member in the testing entry", () => {
    const before = readFileSync(join(dirs[0], "contracts-testing.api.d.ts"), "utf8");
    const after = edit(before, [
      '| "capabilities.declared";',
      '| "capabilities.declared" | "globals.meta";',
    ]);
    expect(check(after, before, "@opendesignai/contracts/testing")).toEqual({
      breaking: [],
      added: [],
      widened: [
        'CheckId: members added ("globals.meta"); products treat unknown members as "unknown"',
      ],
    });
  });

  it("rejects a new CheckId member in the root entry", () => {
    const before = readFileSync(join(dirs[0], "contracts-testing.api.d.ts"), "utf8");
    const after = edit(before, [
      '| "capabilities.declared";',
      '| "capabilities.declared" | "globals.meta";',
    ]);
    expect(check(after, before).breaking).not.toEqual([]);
  });

  const openUnions = [...WIDENABLE_UNIONS].flatMap(([entry, unions]) =>
    [...unions].map(([name, fallback]) => ({ entry, name, fallback })),
  );
  it.each(openUnions)(
    "$entry exports $name as a union with fallback $fallback",
    ({ entry, name, fallback }) => {
      const api = apiOf(
        files
          .map((file) => readFileSync(file, "utf8"))
          .filter((text) => text.startsWith(`// API snapshot of ${entry} (`))
          .join("\n"),
      );
      const [code] = api.get(name) ?? [];
      expect(code).toMatch(new RegExp(`^type ${name}=`));
      expect(code?.slice(`type ${name}=`.length).split("|")).toContain(fallback);
    },
  );
});

describe("compareApis: overloads", () => {
  const OVERLOADS = `export interface Host {
  get(key: string): string;
  get(key: string, fallback: number): number;
}
export declare function read(key: string): string;
export declare function read(key: string, fallback: number): number;
`;
  const checkOverloads = (after: string) => check(after, OVERLOADS);

  it("refuses a parameter added to an overload before the last, which can take a later overload's calls", () => {
    const method = edit(OVERLOADS, [
      "get(key: string): string",
      "get(key: string, fallback?: number): string",
    ]);
    expect(checkOverloads(method).breaking).toEqual([
      "Host.get: changed (get(key:string):string → get(key:string,fallback?:number):string)",
    ]);
    const fn = edit(OVERLOADS, [
      "read(key: string): string",
      "read(key: string, fallback?: number): string",
    ]);
    expect(checkOverloads(fn).breaking).toEqual([
      "read: parameter added to an overload before the last (fallback?:number)",
    ]);
  });

  it("accepts an optional trailing parameter on the last overload", () => {
    const method = edit(OVERLOADS, [
      "get(key: string, fallback: number): number",
      "get(key: string, fallback: number, strict?: boolean): number",
    ]);
    expect(checkOverloads(method).breaking).toEqual([]);
    const fn = edit(OVERLOADS, [
      "read(key: string, fallback: number): number",
      "read(key: string, fallback: number, strict?: boolean): number",
    ]);
    expect(checkOverloads(fn).breaking).toEqual([]);
  });
});
