import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  CAPABILITY_ID_PATTERN,
  parseCapabilityId,
  toCapabilityId,
  versionMajor,
} from "./capability-id.ts";
import {
  ENTRY_VERSION_PATTERN,
  EXPOSE_PATTERN,
  MESSAGE_KEY_MAX_LENGTH,
  NAMESPACE_MAX_LENGTH,
  NAMESPACE_PATTERN,
  NAV_PATH_PATTERN,
  PRODUCT_NAME_MAX_LENGTH,
  PRODUCT_NAME_PATTERN,
  SPEC_VERSION_PATTERN,
  STORAGE_SCHEMA_VERSION_MAX,
  compareSpecVersions,
  isProductLoadingEntry,
  isProductManifest,
  unknownManifestFields,
  validateManifest,
} from "./manifest.ts";
import { RESERVED_PRODUCT_NAMES } from "./registry.ts";
import schemaJson from "../schema/product-manifest.v1.json" with { type: "json" };

const schema: Record<string, unknown> = schemaJson;
const validateWithSchema = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

const valid = {
  specVersion: "1",
  name: "motion",
  version: "0.1.0",
  od: { kind: "product", capabilities: ["session@1"], optionalCapabilities: ["models@1"] },
};

function withOd(od: Record<string, unknown>) {
  return { ...valid, od: { ...valid.od, ...od } };
}

const mountEntry = { expose: "./App", version: "1" };
const app = (fields: Record<string, unknown>) => withOd({ app: { mount: mountEntry, ...fields } });
const loading = { version: "1", html: "<div></div>", css: "", providesHeader: true };
const mount = (fields: Record<string, unknown>) => app({ mount: { ...mountEntry, ...fields } });
const hydrate = { expose: "./Hydrate", version: "1" };
const server = {
  expose: "./Server",
  version: "1",
  routes: [{ path: "/explore", timeoutMs: 1200, data: { catalog: "/api/template-catalog" } }],
};

const nav = (fields: Record<string, unknown>) =>
  app({ nav: [{ path: "/brand-kit", label: "Brand Kit", ...fields }] });

describe("version one startup markup", () => {
  it("accepts a scoped surface with local SVG shapes and an accessible label", () => {
    const entry = {
      ...loading,
      html: `<div data-od-startup-content><svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" viewBox="0 0 16 16"><defs><clipPath id="clip"><rect width="16" height="16"/></clipPath></defs><g clip-path="url(#clip)"><path d="M0 0L16 16" stroke="currentColor"/></g></svg><span\tlang="en">Opening…</span></div>`,
      css: `[data-od-startup="alpha"] span:nth-child(n + 2) { color: currentColor; } @media (max-width: 600px) { [data-od-startup="alpha"] { margin: 0; } }`,
    };
    expect(isProductLoadingEntry(entry)).toBe(true);
    expect(validateManifest(app({ loading: entry }))).toEqual([]);
  });

  it.each([
    ["html", "<div></div></div>"],
    ["html", "<div/>"],
    ["html", "<form></form>"],
    ["html", '<script type="application/json">{}</script>'],
    ["html", '<span onclick="">Opening</span>'],
    ["html", '<span\u00a0class="label">Opening</span>'],
    ["html", "<svg><foreignObject/></svg>"],
    ["html", '<svg><path fill="url(#other)"/></svg>'],
    ["css", ".box { color: red; }</STYLE>"],
    ["css", "} .box { color: red; }"],
    ["css", '@import "theme.css";'],
    ["css", '.box { background: image-set("cover.png" 1x); }'],
    ["css", '.box { background: u\\72l("cover.png"); }'],
    ["css", '[data-od-startup] .box { content: "first\fsecond"; }'],
    ["css", "body { color: currentColor; }"],
    ["css", "[data-od-startup] + .shell { color: currentColor; }"],
  ])("refuses invalid %s in the loading surface", (field, value) => {
    const entry = { ...loading, [field]: value };
    expect(isProductLoadingEntry(entry)).toBe(false);
    expect(validateManifest(app({ loading: entry }))).toEqual([
      expect.objectContaining({ path: `od.app.loading.${field}` }),
    ]);
  });
});

/** Manifests on both sides of every rule; each must get the same verdict from TS and schema. */
const corpus: [string, unknown][] = [
  ["minimal valid", valid],
  ["static app load", app({ loading, preload: ["./App", "./worker/Entry"] })],
  ["non-string markup", app({ loading: { ...loading, html: [] } })],
  ["non-string CSS", app({ loading: { ...loading, css: 1 } })],
  [
    "Unicode loading limits",
    app({ loading: { ...loading, html: "😀".repeat(16384), css: `/*${"😀".repeat(8188)}*/` } }),
  ],
  ["unversioned static load", app({ loading: { html: "<div></div>", css: "" } })],
  ["invalid header flag", app({ loading: { ...loading, providesHeader: "true" } })],
  ["duplicate preloads", app({ preload: ["./App", "./App"] })],
  ["URL instead of expose", app({ preload: ["/assets/main.js"] })],
  ["no optional capabilities", withOd({ optionalCapabilities: undefined })],
  ["empty capabilities", withOd({ capabilities: [] })],
  ["dotted camelCase capability", withOd({ capabilities: ["atom.installComponent@1"] })],
  ["unknown fields everywhere", { ...valid, author: { name: "x" }, od: { ...valid.od, x: {} } }],
  ["$schema string", { ...valid, $schema: "https://open-design.ai/schemas/product.v1.json" }],
  ["$schema number", { ...valid, $schema: 1 }],
  ["root array", [valid]],
  ["root null", null],
  ["root string", "manifest"],
  ["missing specVersion", { ...valid, specVersion: undefined }],
  ["numeric specVersion", { ...valid, specVersion: 1 }],
  ["specVersion 0", { ...valid, specVersion: "0" }],
  ["specVersion 1.0", { ...valid, specVersion: "1.0" }],
  ["specVersion 12", { ...valid, specVersion: "12" }],
  ["missing name", { ...valid, name: undefined }],
  ["upper-case name", { ...valid, name: "Motion" }],
  ["name with dot", { ...valid, name: "motion.app" }],
  ["name with dash", { ...valid, name: "motion-studio" }],
  ["name starting with digit", { ...valid, name: "1motion" }],
  ["name at max length", { ...valid, name: "a".repeat(PRODUCT_NAME_MAX_LENGTH) }],
  ["name over max length", { ...valid, name: "a".repeat(PRODUCT_NAME_MAX_LENGTH + 1) }],
  ...[...RESERVED_PRODUCT_NAMES.keys()].map((name): [string, unknown] => [
    `reserved name ${name}`,
    { ...valid, name },
  ]),
  ["name that starts like a reserved one", { ...valid, name: "api-docs" }],
  ["name that ends like a reserved one", { ...valid, name: "my-settings" }],
  ["title", { ...valid, title: "Motion Studio" }],
  ["empty title", { ...valid, title: "" }],
  ["numeric title", { ...valid, title: 1 }],
  ["title_i18n", { ...valid, title_i18n: { en: "Motion Studio", "zh-CN": "动效工作室" } }],
  ["empty title_i18n", { ...valid, title_i18n: {} }],
  ["title_i18n with a number", { ...valid, title_i18n: { en: "Motion", ja: 1 } }],
  ["title_i18n string", { ...valid, title_i18n: "Motion" }],
  ["title_i18n array", { ...valid, title_i18n: ["Motion"] }],
  ["empty version", { ...valid, version: "" }],
  ["numeric version", { ...valid, version: 1 }],
  ["missing od", { ...valid, od: undefined }],
  ["od array", { ...valid, od: [] }],
  ["kind skill", withOd({ kind: "skill" })],
  ["missing kind", { ...valid, od: { capabilities: [] } }],
  ["missing capabilities", { ...valid, od: { kind: "product" } }],
  ["capabilities not array", withOd({ capabilities: "session@1" })],
  ["capability without major", withOd({ capabilities: ["session"] })],
  ["capability major 0", withOd({ capabilities: ["session@0"] })],
  ["capability major 10 digits", withOd({ capabilities: ["session@1234567890"] })],
  ["capability major 9 digits", withOd({ capabilities: ["session@123456789"] })],
  ["capability upper-case", withOd({ capabilities: ["Session@1"] })],
  ["capability trailing dot", withOd({ capabilities: ["atom.@1"] })],
  ["capability number item", withOd({ capabilities: [1] })],
  ["duplicate capability", withOd({ capabilities: ["session@1", "session@1"] })],
  ["two majors of one capability", withOd({ capabilities: ["session@1", "session@2"] })],
  ["optional not array", withOd({ optionalCapabilities: {} })],
  ["optional malformed", withOd({ optionalCapabilities: ["models"] })],
  ["optional duplicate", withOd({ optionalCapabilities: ["models@1", "models@1"] })],
  ["same id required and optional", withOd({ optionalCapabilities: ["session@1"] })],
  // Optional fields: checked only when present; unknown sub-fields are allowed.
  ["app with a mount entry", app({})],
  ["paired streaming entries", app({ hydrate, server })],
  ["server metadata without hydrate", app({ server })],
  ["invalid hydrate module", app({ hydrate: { ...hydrate, expose: "../Server" }, server })],
  [
    "invalid streaming timeout",
    app({ hydrate, server: { ...server, routes: [{ path: "/explore", timeoutMs: 0 }] } }),
  ],
  [
    "invalid streaming path",
    app({
      hydrate,
      server: { ...server, routes: [{ path: "/explore?detail=1", timeoutMs: 500 }] },
    }),
  ],
  [
    "invalid streaming dependency",
    app({
      hydrate,
      server: {
        ...server,
        routes: [
          { path: "/explore", timeoutMs: 500, data: { catalog: "https://example.invalid" } },
        ],
      },
    }),
  ],
  ["app without a mount entry", withOd({ app: {} })],
  ["app not object", withOd({ app: [] })],
  ["mount not object", app({ mount: "./App" })],
  ["mount with unknown fields", mount({ preload: true })],
  ["expose nested", mount({ expose: "./motion/App" })],
  ["expose without ./", mount({ expose: "App" })],
  ["expose with parent", mount({ expose: "../App" })],
  ["expose with extension", mount({ expose: "./App.js" })],
  ["missing expose", mount({ expose: undefined })],
  ["mount version 99", mount({ version: "99" })],
  ["mount version number", mount({ version: 1 })],
  ["mount version 0", mount({ version: "0" })],
  ["mount version 1.0", mount({ version: "1.0" })],
  ["missing mount version", mount({ version: undefined })],
  ["old routes field (unknown)", app({ routes: [{ path: "/motion" }] })],
  ["empty nav", app({ nav: [] })],
  ["nav not array", app({ nav: {} })],
  ["nav item not object", app({ nav: ["/brand-kit"] })],
  ["nav item", nav({})],
  ["nav item with unknown fields", nav({ icon: "palette" })],
  ["nav item at home", nav({ path: "/" })],
  ["nav item nested", nav({ path: "/models/hub" })],
  ["nav item without leading slash", nav({ path: "brand-kit" })],
  ["nav item with trailing slash", nav({ path: "/brand-kit/" })],
  ["nav item with param", nav({ path: "/editor/:projectId" })],
  ["nav item with dot segment", nav({ path: "/x/../y" })],
  ["nav item with query", nav({ path: "/explore?tab=new" })],
  ["nav item absolute URL", nav({ path: "https://example.com" })],
  ["nav item missing path", nav({ path: undefined })],
  ["nav label dotted key", nav({ label: "nav.brandKit" })],
  ["nav label empty", nav({ label: "" })],
  ["nav label number", nav({ label: 1 })],
  ["nav label at max length", nav({ label: "a".repeat(MESSAGE_KEY_MAX_LENGTH) })],
  ["nav label over max length", nav({ label: "a".repeat(MESSAGE_KEY_MAX_LENGTH + 1) })],
  ["nav label of astral characters", nav({ label: "🎬".repeat(MESSAGE_KEY_MAX_LENGTH) })],
  ["missing nav label", nav({ label: undefined })],
  ["nav label_i18n", nav({ label_i18n: { "zh-CN": "品牌套件", ja: "ブランドキット" } })],
  ["nav label_i18n empty", nav({ label_i18n: {} })],
  ["nav label_i18n with a number", nav({ label_i18n: { "zh-CN": "品牌套件", ja: 1 } })],
  ["nav label_i18n string", nav({ label_i18n: "品牌套件" })],
  ["nav label_i18n array", nav({ label_i18n: ["品牌套件"] })],
  ["nav label_i18n null", nav({ label_i18n: null })],
  ["nav label_i18n without label", nav({ label: undefined, label_i18n: { en: "Brand Kit" } })],
  // Not part of the contract: the namespaces are the product's `name`, so these are unknown
  // fields, allowed with any value.
  ["od.app.i18n (unknown field)", app({ i18n: { namespace: "Motion" } })],
  ["od.app.i18n not object (unknown field)", app({ i18n: "motion" })],
  ["od.tools (unknown field)", withOd({ tools: { namespace: "open_motion" } })],
  ["od.tools not object (unknown field)", withOd({ tools: "motion" })],
  // `od.service` is not part of the contract: the API path is always /api/<name>.
  ["service prefix (unknown field)", withOd({ service: { prefix: "/motion-api" } })],
  ["tracking product", withOd({ tracking: { product: "motion-web" } })],
  ["tracking product empty", withOd({ tracking: { product: "" } })],
  ["tracking product at max length", withOd({ tracking: { product: "a".repeat(64) } })],
  ["empty storage", withOd({ storage: {} })],
  ["storage schema version 2", withOd({ storage: { schemaVersion: 2 } })],
  ["storage schema version 0", withOd({ storage: { schemaVersion: 0 } })],
  ["storage schema version 1.5", withOd({ storage: { schemaVersion: 1.5 } })],
  ["storage schema version string", withOd({ storage: { schemaVersion: "1" } })],
  ["storage schema version at max", withOd({ storage: { schemaVersion: 999_999_999 } })],
  ["storage schema version over max", withOd({ storage: { schemaVersion: 1_000_000_000 } })],
  ["storage not object", withOd({ storage: 1 })],
];

/** Deterministic mutations of the valid manifest, to probe combinations the corpus misses. */
function mutations(): [string, unknown][] {
  const values: unknown[] = [null, 0, 1, "", "1", "x", "session@1", [], ["session@1"], {}, true];
  const paths = [
    "specVersion",
    "name",
    "title",
    "title_i18n",
    "version",
    "od",
    "od.kind",
    "od.capabilities",
    "od.optionalCapabilities",
    "od.app",
    "od.tools",
    "od.tracking",
    "od.storage",
  ];
  const out: [string, unknown][] = [];
  for (const path of paths) {
    for (const value of values) {
      const copy = structuredClone(valid) as unknown as Record<string, Record<string, unknown>>;
      const [head = "", tail] = path.split(".");
      if (tail) (copy[head] as Record<string, unknown>)[tail] = value;
      else (copy as Record<string, unknown>)[head] = value;
      out.push([`${path} = ${JSON.stringify(value)}`, copy]);
    }
  }
  return out;
}

describe("validateManifest agrees with schema/product-manifest.v1.json", () => {
  it.each([...corpus, ...mutations()])("%s", (_name, manifest) => {
    // Serialize first: the schema judges JSON, where undefined properties do not exist.
    const json: unknown = JSON.parse(JSON.stringify(manifest) ?? "null");
    expect(validateManifest(json).length === 0).toBe(validateWithSchema(json));
  });

  it.each([
    ["empty list", [], true],
    ["exact key", [{ key: "drafts", legacy: "old drafts" }], true],
    ["prefix mapping", [{ key: "draft:*", legacy: "old:draft:*", area: "session" }], true],
    ["longest key prefix", [{ key: `${"a".repeat(128)}*`, legacy: "old-*" }], true],
    ["future fields", [{ key: "drafts", legacy: "oldDrafts", future: true }], true],
    ["null", null, false],
    ["non-array", {}, false],
    ["non-object entry", ["drafts"], false],
    ["missing target", [{ legacy: "oldDrafts" }], false],
    ["missing source", [{ key: "drafts" }], false],
    ["empty source", [{ key: "drafts", legacy: "" }], false],
    ["invalid target", [{ key: "draft s", legacy: "oldDrafts" }], false],
    ["long target", [{ key: "a".repeat(129), legacy: "oldDrafts" }], false],
    ["wrong area", [{ key: "drafts", legacy: "oldDrafts", area: "cookies" }], false],
    ["interior wildcard", [{ key: "d*fts", legacy: "oldDrafts" }], false],
    ["wildcard without prefix", [{ key: "*", legacy: "old-*" }], false],
    ["prefix mapped to exact key", [{ key: "draft:*", legacy: "old" }], false],
    ["exact key mapped to prefix", [{ key: "drafts", legacy: "old-*" }], false],
    ["platform namespace", [{ key: "drafts", legacy: "od.another.v1.drafts" }], false],
    ["platform prefix", [{ key: "draft:*", legacy: "od.another.v1.*" }], false],
  ])("validates legacy storage keys in both implementations: %s", (_name, legacyKeys, accepted) => {
    const manifest = withOd({ storage: { legacyKeys } });
    expect(validateWithSchema(manifest)).toBe(accepted);
    expect(isProductManifest(manifest)).toBe(accepted);
  });

  it("reports only unknown fields inside legacy storage entries", () => {
    expect(
      unknownManifestFields(
        withOd({
          storage: { legacyKeys: [{ key: "drafts", legacy: "oldDrafts", future: true }] },
        }),
      ),
    ).toEqual(["od.storage.legacyKeys[0].future"]);
  });

  it("uses the same patterns as the TypeScript validator", () => {
    const properties = schema.properties as Record<
      string,
      { pattern?: string; maxLength?: number }
    >;
    const defs = schema.$defs as Record<string, { pattern: string }>;
    expect(properties.specVersion?.pattern).toBe(SPEC_VERSION_PATTERN);
    expect(properties.name?.pattern).toBe(PRODUCT_NAME_PATTERN);
    expect(properties.name?.maxLength).toBe(PRODUCT_NAME_MAX_LENGTH);
    expect(defs.CapabilityId?.pattern).toBe(CAPABILITY_ID_PATTERN);
    const entry = (name: string) =>
      (defs[name] as unknown as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(entry("MountEntry").expose?.pattern).toBe(EXPOSE_PATTERN);
    expect(entry("MountEntry").version?.pattern).toBe(ENTRY_VERSION_PATTERN);
    expect(entry("NavItem").path?.pattern).toBe(NAV_PATH_PATTERN);
    expect(entry("NavItem").label).toMatchObject({
      minLength: 1,
      maxLength: MESSAGE_KEY_MAX_LENGTH,
    });
    // `label_i18n` follows the same rule as `title_i18n`.
    expect(entry("NavItem").label_i18n?.$ref).toBe(
      (properties.title_i18n as unknown as { $ref: string }).$ref,
    );
    expect(defs.Namespace).toEqual({
      type: "string",
      pattern: NAMESPACE_PATTERN,
      maxLength: NAMESPACE_MAX_LENGTH,
    });
    const od = properties.od as unknown as {
      properties: Record<string, { properties: Record<string, { pattern?: string }> }>;
    };
    expect(od.properties.service).toBeUndefined();
    expect(od.properties.tools).toBeUndefined();
    expect(od.properties.app?.properties.i18n).toBeUndefined();
    expect(od.properties.storage?.properties.schemaVersion).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: STORAGE_SCHEMA_VERSION_MAX,
    });
  });
});

describe("reserved product names", () => {
  it.each([...RESERVED_PRODUCT_NAMES])(
    "%s is refused by validateManifest and by the JSON Schema",
    (name, reason) => {
      const manifest = { ...valid, name };
      expect(validateWithSchema(manifest)).toBe(false);
      expect(validateManifest(manifest)).toContainEqual({
        path: "name",
        message: expect.stringContaining(name === "__od" ? "must match" : `is reserved: ${reason}`),
      });
    },
  );

  it("are the same list in the JSON Schema and in RESERVED_PRODUCT_NAMES", () => {
    const name = (schema.properties as Record<string, { not?: { enum?: unknown } }>).name;
    expect(name?.not?.enum).toEqual([...RESERVED_PRODUCT_NAMES.keys()]);
  });
});

describe("validateManifest", () => {
  it("reports each problem with a path", () => {
    expect(
      validateManifest(withOd({ capabilities: ["session", "billing@1", "billing@1"] })),
    ).toEqual([
      { path: "od.capabilities[0]", message: expect.stringContaining("capability id") },
      { path: "od.capabilities[2]", message: "is listed more than once" },
    ]);
    expect(isProductManifest(valid)).toBe(true);
  });

  it("ends each message with the offending value", () => {
    const messages = validateManifest({
      ...valid,
      specVersion: 1,
      name: "Motion",
      title_i18n: { en: "Motion", ja: null },
      od: { kind: "skill", capabilities: ["session", "x".repeat(80)], tracking: { product: "M" } },
    }).map((problem) => `${problem.path}: ${problem.message}`);
    expect(messages).toEqual([
      'specVersion: must be a positive integer string, e.g. "1" (got 1)',
      'name: must match ^[a-z][a-z0-9-]*$ and be at most 64 characters (got "Motion")',
      "title_i18n.ja: must be a string (got null)",
      'od.kind: must be "product" (got "skill")',
      `od.capabilities[0]: must be a capability id matching ${CAPABILITY_ID_PATTERN} (got "session")`,
      `od.capabilities[1]: must be a capability id matching ${CAPABILITY_ID_PATTERN} (got "${"x".repeat(58)}…)`,
      'od.tracking.product: must be a string matching ^[a-z][a-z0-9-]*$, at most 64 characters (got "M")',
    ]);
    expect(validateManifest({ ...valid, version: undefined })[0]?.message).toBe(
      "must be a non-empty string (missing)",
    );
  });

  it("checks label_i18n like title_i18n, per navigation entry", () => {
    const problems = validateManifest(
      app({
        nav: [
          { path: "/", label: "Home", label_i18n: { "zh-CN": "首页" } },
          { path: "/skills", label: "Skills", label_i18n: { "zh-CN": 1 } },
          { path: "/brand-kit", label: "Brand Kit", label_i18n: {} },
        ],
      }),
    ).map((problem) => `${problem.path}: ${problem.message}`);
    expect(problems).toEqual([
      "od.app.nav[1].label_i18n.zh-CN: must be a string (got 1)",
      "od.app.nav[2].label_i18n: must be an object of strings with at least one entry (got {})",
    ]);
    expect(
      unknownManifestFields(app({ nav: [{ path: "/", label: "Home", label_i18n: { en: "H" } }] })),
    ).toEqual([]);
  });

  it("lists unknown fields as dotted paths, inside the optional fields too", () => {
    expect(
      unknownManifestFields({
        ...valid,
        tools: {},
        od: {
          ...valid.od,
          superAgentModes: [],
          app: {
            mount: { expose: "./App", version: "1", preload: true },
            nav: [{ path: "/", label: "Home", icon: "home" }],
            i18n: { namespace: "motion" },
            routes: [],
            panels: [],
          },
          tools: { namespace: "motion", profile: "motion" },
          service: { prefix: "/api/motion" },
        },
      }),
    ).toEqual([
      "tools",
      "od.superAgentModes",
      "od.tools",
      "od.service",
      "od.app.i18n",
      "od.app.routes",
      "od.app.panels",
      "od.app.mount.preload",
      "od.app.nav[0].icon",
    ]);
    expect(unknownManifestFields("nope")).toEqual([]);
  });
});

describe("capability ids and versions", () => {
  it("parses names and majors", () => {
    expect(parseCapabilityId("session@1")).toEqual({ name: "session", major: 1 });
    expect(parseCapabilityId("atom.exec@12")).toEqual({ name: "atom.exec", major: 12 });
    expect(parseCapabilityId("session")).toBeNull();
    expect(parseCapabilityId("session@01")).toBeNull();
  });

  it("reads the major of descriptor versions", () => {
    expect(versionMajor("1")).toBe(1);
    expect(versionMajor("2.3.4")).toBe(2);
    expect(versionMajor("1.0.0-beta")).toBeNull();
    expect(versionMajor("v1")).toBeNull();
    expect(toCapabilityId("session", "1.2.0")).toBe("session@1");
    expect(toCapabilityId("Session", "1")).toBeNull();
  });

  it("compares spec versions numerically", () => {
    expect(compareSpecVersions("2", "10")).toBe(-1);
    expect(compareSpecVersions("3", "3")).toBe(0);
    expect(compareSpecVersions("x", "1")).toBeNaN();
  });
});
