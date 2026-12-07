/**
 * The product manifest (`open-design.json`).
 *
 * Only the envelope is frozen: `specVersion`, `name`, `version`, `od.kind`,
 * `od.capabilities` and `od.optionalCapabilities`. Everything else is an optional field:
 * the display name (`title`, `title_i18n`), the mount entry (`od.app.mount`, with its own
 * version), navigation (`od.app.nav`, labels per locale in `label_i18n`), the analytics
 * override (`od.tracking`) and the storage
 * schema version (`od.storage`). `name` is the product's only id: the API path, storage prefix,
 * event namespace, message namespace, registry name, `HostInfo.product` and the mount path
 * `/<name>` all use it (see `productBinding`).
 * A host ignores fields it does not know; Super Agent modes and other entry points arrive
 * later as new optional fields, each with its own version.
 */
import { CAPABILITY_ID_PATTERN, parseCapabilityId, type CapabilityId } from "./capability-id.ts";
import {
  STORAGE_KEY_PATTERN,
  STORAGE_KEY_PREFIX,
  type StorageArea,
} from "./capabilities/storage.ts";
import { isPlainObject } from "./json.ts";
import { RESERVED_PRODUCT_NAMES } from "./registry.ts";
import { isStaticStartupCss, isStaticStartupHtml } from "./startup-markup.ts";

/** Highest manifest `specVersion` this package understands. */
export const SPEC_VERSION = "1";

export const MANIFEST_FILE_NAME = "open-design.json";

export const PRODUCT_NAME_PATTERN = "^[a-z][a-z0-9-]*$";
export const PRODUCT_NAME_MAX_LENGTH = 64;
export const SPEC_VERSION_PATTERN = "^[1-9][0-9]*$";

/** An exposed module, written like a package export subpath: `./App`. */
export const EXPOSE_PATTERN = "^\\./[A-Za-z0-9_][A-Za-z0-9_-]*(?:/[A-Za-z0-9_][A-Za-z0-9_-]*)*$";
/** The version of an entry point, such as `od.app.mount.version`: a positive integer string. */
export const ENTRY_VERSION_PATTERN = "^[1-9][0-9]*$";
/**
 * A path inside a product, relative to its `basePath`: `/` (the product's home) or static
 * segments such as `/brand-kit`, with no trailing slash, parameters or dot segments.
 */
export const NAV_PATH_PATTERN =
  "^/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*)?$";
/** Longest message key a manifest may use (`od.app.nav[].label`). */
export const MESSAGE_KEY_MAX_LENGTH = 128;
/** Ids a manifest may set besides `name`: `od.tracking.product`. */
export const NAMESPACE_PATTERN = "^[a-z][a-z0-9-]*$";
export const NAMESPACE_MAX_LENGTH = 64;
/** Highest `od.storage.schemaVersion`; versions are integers from 1. */
export const STORAGE_SCHEMA_VERSION_MAX = 999_999_999;

/**
 * The product's one mount entry. The shell mounts it on `/<name>/*` with `basePath` `/<name>`;
 * the product's own router handles every path below.
 */
export interface ProductMountEntry {
  /**
   * Module that exports `mount`, as a package export subpath (`./App`). The same name is the
   * exposed module under module federation, so the product code does not change.
   */
  expose: string;
  /**
   * Version of the mount entry the module implements (`MOUNT_ENTRY_VERSIONS`). A host that does
   * not know it does not load the product.
   */
  version: string;
}

/**
 * A navigation entry the shell shows for the product, in manifest order. The shell shows it
 * without loading the product: `label_i18n[locale]`, else `label`.
 */
export interface ProductNavItem {
  /** Path inside the product, relative to `basePath`: `/` or `/brand-kit` (`NAV_PATH_PATTERN`). */
  path: string;
  /**
   * The label's source text (1–128 characters), shown when `label_i18n` has no entry for the
   * locale. It is also the message key in the product's namespace, its `name`.
   */
  label: string;
  /** The label per locale, `{ "zh-CN": "…" }`, as `title_i18n`; falls back to `label`. */
  label_i18n?: Record<string, string>;
}

/** The product's user interface: one mount point, under `/<name>`. */
export interface ProductApp {
  mount: ProductMountEntry;
  /** Paired React entry that hydrates the server view inside the host root. */
  hydrate?: ProductMountEntry;
  /** Optional public first render. The host matches exact product-relative paths. */
  server?: ProductServerEntry;
  /** Optional navigation entries for the shell's frame. */
  nav?: ProductNavItem[];
  /** Optional first-paint placeholder from the trusted product build. */
  loading?: ProductLoadingEntry;
  /** Modules to preload, named as expose subpaths and resolved by the host's build. */
  preload?: string[];
}

export interface ProductLoadingEntry {
  /** Version of the static loading entry format. */
  version: string;
  /** Static HTML fragment for the loading surface. */
  html: string;
  /** Critical CSS, scoped to the product's loading surface. */
  css: string;
  /** The mounted product supplies header slots and does not use the shell header during startup. */
  providesHeader?: boolean;
}

export interface ProductServerEntry extends ProductMountEntry {
  routes: {
    path: string;
    timeoutMs: number;
    /** Named anonymous GETs relative to the registered product service. */
    data?: Record<string, string>;
  }[];
}

export interface LegacyStorageKey {
  key: string;
  legacy: string;
  area?: StorageArea;
}

export interface ProductManifestOd {
  kind: "product";
  /** Capabilities the product cannot run without. */
  capabilities: CapabilityId[];
  /** Capabilities the product uses when present and hides features for when absent. */
  optionalCapabilities?: CapabilityId[];
  app?: ProductApp;
  /**
   * Overrides the product id the shell adds to every analytics event, to continue an existing
   * series; defaults to `name`. Nothing else reads it.
   */
  tracking?: { product: string };
  /**
   * Schema version of the product's stored data, part of every storage key
   * (`od.motion.v2.drafts`); defaults to 1. Bump it when stored data changes incompatibly.
   */
  storage?: { schemaVersion?: number; legacyKeys?: LegacyStorageKey[] };
}

export interface ProductManifest {
  $schema?: string;
  specVersion: string;
  /**
   * The product id, short and the only one: `motion`, `game`. The API path (`/api/<name>/`),
   * the storage prefix, the event namespace (`<name>:`), the registry and `HostInfo.product`
   * use it as is.
   */
  name: string;
  /** Display name, e.g. `OpenMotion`. Only shown to people; never an id. */
  title?: string;
  /** Display name per locale, e.g. `{ "zh-CN": "…" }`; falls back to `title`. */
  title_i18n?: Record<string, string>;
  version: string;
  od: ProductManifestOd;
}

export interface ManifestProblem {
  /** Dotted path to the offending field, e.g. `od.capabilities[1]`; empty for the root. */
  path: string;
  message: string;
}

const PRODUCT_NAME = new RegExp(PRODUCT_NAME_PATTERN);
const SPEC_VERSION_RE = new RegExp(SPEC_VERSION_PATTERN);

type StringRule = { pattern: string; re: RegExp; maxLength?: number };
const stringRule = (pattern: string, maxLength?: number): StringRule =>
  maxLength === undefined
    ? { pattern, re: new RegExp(pattern) }
    : { pattern, re: new RegExp(pattern), maxLength };
const EXPOSE = stringRule(EXPOSE_PATTERN);
const ENTRY_VERSION = stringRule(ENTRY_VERSION_PATTERN);
const NAV_PATH = stringRule(NAV_PATH_PATTERN);
const NAMESPACE = stringRule(NAMESPACE_PATTERN, NAMESPACE_MAX_LENGTH);
const LEGACY_TARGET = stringRule(`${STORAGE_KEY_PATTERN.slice(0, -1)}\\*?$`);
const LEGACY_EXACT = stringRule(`^(?!${STORAGE_KEY_PREFIX.replace(".", "\\.")})[^*]+$`);
const LEGACY_PATTERN = stringRule(`${LEGACY_EXACT.pattern.slice(0, -1)}\\*$`);

/** Fields the contract defines, per object; everything else is reported as unknown. */
const KNOWN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "": ["$schema", "specVersion", "name", "title", "title_i18n", "version", "od"],
  od: ["kind", "capabilities", "optionalCapabilities", "app", "tracking", "storage"],
  "od.app": ["mount", "hydrate", "server", "nav", "loading", "preload"],
  "od.app.hydrate": ["expose", "version"],
  "od.app.server": ["expose", "version", "routes"],
  "od.app.server.routes[]": ["path", "timeoutMs", "data"],
  "od.app.mount": ["expose", "version"],
  "od.app.loading": ["version", "html", "css", "providesHeader"],
  "od.app.nav[]": ["path", "label", "label_i18n"],
  "od.tracking": ["product"],
  "od.storage": ["schemaVersion", "legacyKeys"],
  "od.storage.legacyKeys[]": ["key", "legacy", "area"],
};

export function isProductName(name: string): boolean {
  return name.length <= PRODUCT_NAME_MAX_LENGTH && PRODUCT_NAME.test(name);
}

/**
 * Validates a manifest. Returns every problem found; an empty list means valid. Optional
 * fields are checked only when present; unknown fields are never problems.
 * `schema/product-manifest.v1.json` encodes the same rules and a test keeps the two in agreement.
 */
export function validateManifest(value: unknown): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  if (!isPlainObject(value)) {
    return [problem("", "must be a JSON object", value)];
  }
  if ("$schema" in value && typeof value.$schema !== "string") {
    problems.push(problem("$schema", "must be a string", value.$schema));
  }
  if (typeof value.specVersion !== "string" || !SPEC_VERSION_RE.test(value.specVersion)) {
    problems.push(
      problem("specVersion", 'must be a positive integer string, e.g. "1"', value.specVersion),
    );
  }
  const reserved =
    typeof value.name === "string" ? RESERVED_PRODUCT_NAMES.get(value.name) : undefined;
  if (typeof value.name !== "string" || !isProductName(value.name)) {
    problems.push(
      problem(
        "name",
        `must match ${PRODUCT_NAME_PATTERN} and be at most ${PRODUCT_NAME_MAX_LENGTH} characters`,
        value.name,
      ),
    );
  } else if (reserved) {
    problems.push(problem("name", `is reserved: ${reserved}`, value.name));
  }
  if ("title" in value && (typeof value.title !== "string" || value.title.length === 0)) {
    problems.push(problem("title", "must be a non-empty string", value.title));
  }
  if ("title_i18n" in value)
    problems.push(...validateLocalizedText(value.title_i18n, "title_i18n"));
  if (typeof value.version !== "string" || value.version.length === 0) {
    problems.push(problem("version", "must be a non-empty string", value.version));
  }
  const od = value.od;
  if (!isPlainObject(od)) {
    problems.push(problem("od", "must be an object", od));
    return problems;
  }
  if (od.kind !== "product") {
    problems.push(problem("od.kind", 'must be "product"', od.kind));
  }
  if (!("capabilities" in od)) {
    problems.push({ path: "od.capabilities", message: "is required (use [] when none)" });
  } else {
    problems.push(...validateCapabilityList(od.capabilities, "od.capabilities"));
  }
  if ("optionalCapabilities" in od) {
    problems.push(...validateCapabilityList(od.optionalCapabilities, "od.optionalCapabilities"));
  }
  if ("app" in od) problems.push(...validateApp(od.app));
  if ("tracking" in od) {
    problems.push(...validateField(od.tracking, "od.tracking", "product", NAMESPACE));
  }
  if ("storage" in od) problems.push(...validateStorage(od.storage));
  return problems;
}

function validateCapabilityList(list: unknown, path: string): ManifestProblem[] {
  if (!Array.isArray(list)) return [problem(path, "must be an array of capability ids", list)];
  const problems: ManifestProblem[] = [];
  const seen = new Set<unknown>();
  list.forEach((item: unknown, index) => {
    if (typeof item !== "string" || parseCapabilityId(item) === null) {
      problems.push(
        problem(
          `${path}[${index}]`,
          `must be a capability id matching ${CAPABILITY_ID_PATTERN}`,
          item,
        ),
      );
    }
    if (seen.has(item)) {
      problems.push({ path: `${path}[${index}]`, message: "is listed more than once" });
    }
    seen.add(item);
  });
  return problems;
}

/** Text per locale, as plugin.v1's `LocalizedText`: an object of strings with one entry or more. */
function validateLocalizedText(value: unknown, path: string): ManifestProblem[] {
  if (!isPlainObject(value) || Object.keys(value).length === 0) {
    return [problem(path, "must be an object of strings with at least one entry", value)];
  }
  return Object.entries(value)
    .filter(([, text]) => typeof text !== "string")
    .map(([locale, text]) => problem(`${path}.${locale}`, "must be a string", text));
}

function validateApp(app: unknown): ManifestProblem[] {
  if (!isPlainObject(app)) return [problem("od.app", "must be an object", app)];
  const problems: ManifestProblem[] = [];
  problems.push(...validateEntry(app.mount, "od.app.mount"));
  if ("hydrate" in app) problems.push(...validateEntry(app.hydrate, "od.app.hydrate"));
  if ("server" in app) problems.push(...validateServer(app.server));
  if ("nav" in app) {
    if (Array.isArray(app.nav)) {
      app.nav.forEach((item: unknown, index) => {
        problems.push(...validateNavItem(item, `od.app.nav[${index}]`));
      });
    } else {
      problems.push(problem("od.app.nav", "must be an array of navigation entries", app.nav));
    }
  }
  if ("loading" in app) problems.push(...validateLoading(app.loading));
  if ("preload" in app) {
    if (!Array.isArray(app.preload) || app.preload.length > 8) {
      problems.push(
        problem("od.app.preload", "must be an array of up to 8 module exposes", app.preload),
      );
    } else {
      const unique = new Set(app.preload);
      if (unique.size !== app.preload.length) {
        problems.push(problem("od.app.preload", "must not contain duplicates", app.preload));
      }
      app.preload.forEach((expose: unknown, index) => {
        problems.push(...validateString(expose, `od.app.preload[${index}]`, EXPOSE));
      });
    }
  }
  return problems;
}

function validateEntry(entry: unknown, path: string): ManifestProblem[] {
  if (!isPlainObject(entry))
    return [problem(path, 'must be an object with "expose" and "version"', entry)];
  return [
    ...validateString(entry.expose, `${path}.expose`, EXPOSE),
    ...validateString(entry.version, `${path}.version`, ENTRY_VERSION),
  ];
}

function validateServer(entry: unknown): ManifestProblem[] {
  const path = "od.app.server";
  const problems = validateEntry(entry, path);
  if (!isPlainObject(entry)) return problems;
  if (!Array.isArray(entry.routes) || entry.routes.length === 0)
    return [...problems, problem(`${path}.routes`, "must be a nonempty array", entry.routes)];
  entry.routes.forEach((route: unknown, index) => {
    const at = `${path}.routes[${index}]`;
    if (!isPlainObject(route)) {
      problems.push(problem(at, "must be an object", route));
      return;
    }
    problems.push(...validateString(route.path, `${at}.path`, NAV_PATH));
    if (
      typeof route.timeoutMs !== "number" ||
      !Number.isInteger(route.timeoutMs) ||
      route.timeoutMs < 1 ||
      route.timeoutMs > 10_000
    )
      problems.push(
        problem(`${at}.timeoutMs`, "must be an integer from 1 to 10000", route.timeoutMs),
      );
    if (!("data" in route)) return;
    if (!isPlainObject(route.data)) {
      problems.push(problem(`${at}.data`, "must be an object", route.data));
      return;
    }
    for (const [key, value] of Object.entries(route.data)) {
      if (
        !NAMESPACE.re.test(key) ||
        typeof value !== "string" ||
        !/^\/api\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/u.test(value)
      )
        problems.push(problem(`${at}.data.${key}`, "must name a static /api/ endpoint", value));
    }
  });
  return problems;
}

function validateLoading(entry: unknown): ManifestProblem[] {
  const path = "od.app.loading";
  if (!isPlainObject(entry)) return [problem(path, "must be an object", entry)];
  const problems = validateString(entry.version, `${path}.version`, ENTRY_VERSION);
  const { html, css, providesHeader } = entry;
  if (typeof html !== "string" || html === "" || [...html].length > 16384) {
    problems.push(problem(`${path}.html`, "must be a string of 1 to 16384 characters", html));
  } else if (entry.version === "1" && !isStaticStartupHtml(html)) {
    problems.push({
      path: `${path}.html`,
      message: "must contain balanced, passive startup markup",
    });
  }
  if (typeof css !== "string" || [...css].length > 8192) {
    problems.push(problem(`${path}.css`, "must be a string of up to 8192 characters", css));
  } else if (entry.version === "1" && !isStaticStartupCss(css)) {
    problems.push({
      path: `${path}.css`,
      message: "must contain balanced, scoped startup styling without external resources",
    });
  }
  if ("providesHeader" in entry && typeof providesHeader !== "boolean") {
    problems.push(problem(`${path}.providesHeader`, "must be a boolean", providesHeader));
  }
  return problems;
}

export function isProductLoadingEntry(value: unknown): value is ProductLoadingEntry {
  return validateLoading(value).length === 0;
}

function validateStorage(storage: unknown): ManifestProblem[] {
  const path = "od.storage";
  if (!isPlainObject(storage)) return [problem(path, "must be an object", storage)];
  const problems: ManifestProblem[] = [];
  const version = storage.schemaVersion;
  if (
    "schemaVersion" in storage &&
    (typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1 ||
      version > STORAGE_SCHEMA_VERSION_MAX)
  ) {
    problems.push(
      problem(
        `${path}.schemaVersion`,
        `must be an integer from 1 to ${STORAGE_SCHEMA_VERSION_MAX}`,
        version,
      ),
    );
  }
  if ("legacyKeys" in storage) {
    const legacyKeys = storage.legacyKeys;
    const listPath = `${path}.legacyKeys`;
    if (Array.isArray(legacyKeys)) {
      legacyKeys.forEach((item: unknown, index) => {
        problems.push(...validateLegacyKey(item, `${listPath}[${index}]`));
      });
    } else {
      problems.push(problem(listPath, "must be an array of legacy storage keys", legacyKeys));
    }
  }
  return problems;
}

function validateLegacyKey(item: unknown, path: string): ManifestProblem[] {
  if (!isPlainObject(item)) return [problem(path, "must be an object", item)];
  const { key, legacy, area } = item;
  const pattern = typeof key === "string" && key.endsWith("*");
  return [
    ...validateString(key, `${path}.key`, LEGACY_TARGET),
    ...validateString(legacy, `${path}.legacy`, pattern ? LEGACY_PATTERN : LEGACY_EXACT),
    ...("area" in item && area !== "local" && area !== "session"
      ? [problem(`${path}.area`, 'must be "local" or "session"', area)]
      : []),
  ];
}

function validateNavItem(item: unknown, path: string): ManifestProblem[] {
  if (!isPlainObject(item)) return [problem(path, "must be an object", item)];
  const label = item.label;
  // Counted in code points, as JSON Schema's maxLength does.
  const length = typeof label === "string" ? [...label].length : 0;
  const labelOk = length > 0 && length <= MESSAGE_KEY_MAX_LENGTH;
  return [
    ...validateString(item.path, `${path}.path`, NAV_PATH),
    ...(labelOk
      ? []
      : [
          problem(
            `${path}.label`,
            `must be a message key of 1 to ${MESSAGE_KEY_MAX_LENGTH} characters`,
            label,
          ),
        ]),
    ...("label_i18n" in item ? validateLocalizedText(item.label_i18n, `${path}.label_i18n`) : []),
  ];
}

/** An object with one required string field, e.g. `od.tracking` with `product`. */
function validateField(
  value: unknown,
  path: string,
  key: string,
  rule: StringRule,
): ManifestProblem[] {
  if (!isPlainObject(value)) return [problem(path, `must be an object with "${key}"`, value)];
  return validateString(value[key], `${path}.${key}`, rule);
}

function validateString(value: unknown, path: string, rule: StringRule): ManifestProblem[] {
  const { pattern, re, maxLength } = rule;
  const fits = maxLength === undefined || (typeof value === "string" && value.length <= maxLength);
  if (typeof value === "string" && re.test(value) && fits) return [];
  const limit = maxLength === undefined ? "" : `, at most ${maxLength} characters`;
  return [problem(path, `must be a string matching ${pattern}${limit}`, value)];
}

/** A problem whose message ends with the offending value, e.g. `(got "session")`. */
function problem(path: string, message: string, value: unknown): ManifestProblem {
  return { path, message: `${message} (${describeValue(value)})` };
}

function describeValue(value: unknown): string {
  if (value === undefined) return "missing";
  let text: string;
  try {
    text = JSON.stringify(value) ?? typeof value;
  } catch {
    text = typeof value;
  }
  return `got ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`;
}

export function isProductManifest(value: unknown): value is ProductManifest {
  return validateManifest(value).length === 0;
}

/**
 * Fields the contract does not define, as dotted paths (`author`, `od.superAgentModes`,
 * `od.app.nav[0].icon`). Hosts ignore them; negotiation reports them so authors notice typos.
 */
export function unknownManifestFields(value: unknown): string[] {
  const unknown: string[] = [];
  const visit = (object: unknown, path: string, known: string): void => {
    if (!isPlainObject(object)) return;
    const fields = KNOWN_FIELDS[known] ?? [];
    for (const key of Object.keys(object)) {
      if (!fields.includes(key)) unknown.push(path === "" ? key : `${path}.${key}`);
    }
  };
  visit(value, "", "");
  if (!isPlainObject(value) || !isPlainObject(value.od)) return unknown;
  const od = value.od;
  visit(od, "od", "od");
  for (const field of ["app", "tracking", "storage"]) {
    visit(od[field], `od.${field}`, `od.${field}`);
  }
  if (isPlainObject(od.storage) && Array.isArray(od.storage.legacyKeys)) {
    od.storage.legacyKeys.forEach((item: unknown, index) => {
      visit(item, `od.storage.legacyKeys[${index}]`, "od.storage.legacyKeys[]");
    });
  }
  if (isPlainObject(od.app)) {
    visit(od.app.mount, "od.app.mount", "od.app.mount");
    visit(od.app.loading, "od.app.loading", "od.app.loading");
    if (Array.isArray(od.app.nav)) {
      od.app.nav.forEach((item: unknown, index) => {
        visit(item, `od.app.nav[${index}]`, "od.app.nav[]");
      });
    }
  }
  return unknown;
}

/** Compares two `specVersion` strings; NaN when either is malformed. */
export function compareSpecVersions(a: string, b: string): number {
  if (!SPEC_VERSION_RE.test(a) || !SPEC_VERSION_RE.test(b)) return Number.NaN;
  return Math.sign(Number(a) - Number(b));
}
