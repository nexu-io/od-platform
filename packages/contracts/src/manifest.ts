/**
 * The product manifest (`open-design.json`).
 *
 * Only the envelope is frozen: `specVersion`, `name`, `version`, `od.kind`,
 * `od.capabilities` and `od.optionalCapabilities`. Field names follow the plugin manifest
 * schema (`open-design.plugin.v1.json`). Any other field is allowed and ignored by hosts
 * that do not know it; new entry points (routes, Super Agent modes, tools) arrive later as
 * new optional fields.
 */
import { CAPABILITY_ID_PATTERN, parseCapabilityId, type CapabilityId } from "./capability-id.ts";
import { isPlainObject } from "./json.ts";

/** Highest manifest `specVersion` this package understands. */
export const SPEC_VERSION = "1";

export const MANIFEST_FILE_NAME = "open-design.json";

export const PRODUCT_NAME_PATTERN = "^[a-z][a-z0-9-]*$";
export const PRODUCT_NAME_MAX_LENGTH = 64;
export const SPEC_VERSION_PATTERN = "^[1-9][0-9]*$";

export interface ProductManifestOd {
  kind: "product";
  /** Capabilities the product cannot run without. */
  capabilities: CapabilityId[];
  /** Capabilities the product uses when present and hides features for when absent. */
  optionalCapabilities?: CapabilityId[];
}

export interface ProductManifest {
  $schema?: string;
  specVersion: string;
  name: string;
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
const KNOWN_ROOT_FIELDS = new Set(["$schema", "specVersion", "name", "version", "od"]);
const KNOWN_OD_FIELDS = new Set(["kind", "capabilities", "optionalCapabilities"]);

export function isProductName(name: string): boolean {
  return name.length <= PRODUCT_NAME_MAX_LENGTH && PRODUCT_NAME.test(name);
}

/**
 * Validates the frozen envelope. Returns every problem found; an empty list means valid.
 * Unknown fields are never problems. `schema/product-manifest.v1.json` encodes the same
 * rules and a test keeps the two in agreement.
 */
export function validateManifest(value: unknown): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  if (!isPlainObject(value)) {
    return [{ path: "", message: "manifest must be a JSON object" }];
  }
  if ("$schema" in value && typeof value.$schema !== "string") {
    problems.push({ path: "$schema", message: "must be a string" });
  }
  if (typeof value.specVersion !== "string" || !SPEC_VERSION_RE.test(value.specVersion)) {
    problems.push({ path: "specVersion", message: 'must be a positive integer string, e.g. "1"' });
  }
  if (typeof value.name !== "string" || !isProductName(value.name)) {
    problems.push({
      path: "name",
      message: `must match ${PRODUCT_NAME_PATTERN} and be at most ${PRODUCT_NAME_MAX_LENGTH} characters`,
    });
  }
  if (typeof value.version !== "string" || value.version.length === 0) {
    problems.push({ path: "version", message: "must be a non-empty string" });
  }
  const od = value.od;
  if (!isPlainObject(od)) {
    problems.push({ path: "od", message: "must be an object" });
    return problems;
  }
  if (od.kind !== "product") {
    problems.push({ path: "od.kind", message: 'must be "product"' });
  }
  if (!("capabilities" in od)) {
    problems.push({ path: "od.capabilities", message: "is required (use [] when none)" });
  } else {
    problems.push(...validateCapabilityList(od.capabilities, "od.capabilities"));
  }
  if ("optionalCapabilities" in od) {
    problems.push(...validateCapabilityList(od.optionalCapabilities, "od.optionalCapabilities"));
  }
  return problems;
}

function validateCapabilityList(list: unknown, path: string): ManifestProblem[] {
  if (!Array.isArray(list)) return [{ path, message: "must be an array of capability ids" }];
  const problems: ManifestProblem[] = [];
  const seen = new Set<unknown>();
  list.forEach((item: unknown, index) => {
    if (typeof item !== "string" || parseCapabilityId(item) === null) {
      problems.push({
        path: `${path}[${index}]`,
        message: `must be a capability id matching ${CAPABILITY_ID_PATTERN}`,
      });
    }
    if (seen.has(item)) {
      problems.push({ path: `${path}[${index}]`, message: "is listed more than once" });
    }
    seen.add(item);
  });
  return problems;
}

export function isProductManifest(value: unknown): value is ProductManifest {
  return validateManifest(value).length === 0;
}

/**
 * Fields the contract does not define, as dotted paths (`od.app`, `author`). Hosts ignore
 * them; negotiation reports them so authors notice typos.
 */
export function unknownManifestFields(value: unknown): string[] {
  if (!isPlainObject(value)) return [];
  const unknown = Object.keys(value).filter((key) => !KNOWN_ROOT_FIELDS.has(key));
  if (isPlainObject(value.od)) {
    for (const key of Object.keys(value.od)) {
      if (!KNOWN_OD_FIELDS.has(key)) unknown.push(`od.${key}`);
    }
  }
  return unknown;
}

/** Compares two `specVersion` strings; NaN when either is malformed. */
export function compareSpecVersions(a: string, b: string): number {
  if (!SPEC_VERSION_RE.test(a) || !SPEC_VERSION_RE.test(b)) return Number.NaN;
  return Math.sign(Number(a) - Number(b));
}
