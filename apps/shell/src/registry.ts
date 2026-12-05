import {
  isInAppPath,
  isProductName,
  RESERVED_PRODUCT_NAMES,
  type PublicRegistry,
} from "@opendesignai/contracts";
import {
  readShellRuntimeSettings,
  type ShellRuntimeSettings,
} from "../../../registry/shell-settings.ts";

/**
 * What the shell reads from `/__od/registry`: the contract's public registry and the shell's
 * own settings. The settings are the gateway's and the shell's, not part of the contract
 * (`@opendesignai/contracts` has no type for them); the gateway checks and publishes the same
 * fields (`apps/gateway/src/registry.ts`, docs/shell.md, registry).
 */
export interface ShellRegistry extends PublicRegistry, ShellRuntimeSettings {
  /** Where `/` leads: an in-app path. */
  home?: string;
  /** Named destinations the shell links to, each an in-app path or an `https:` URL. */
  links?: Record<string, string>;
}

/** What the shell starts with when the registry cannot be read: no products. */
const EMPTY_REGISTRY: ShellRegistry = { products: [] };

/**
 * How long the shell waits for `/__od/registry` before it starts with no products.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export const REGISTRY_TIMEOUT_MS = 5_000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Loads the enabled products and the shell settings from the gateway. The shell must still
 * start when the gateway is slow, unreachable or returns garbage, so every failure, a timeout
 * included, falls back to an empty registry (no product navigation, shell pages still work).
 */
export async function loadRegistry(
  fetchImpl: Fetch = fetch,
  timeoutMs: number = REGISTRY_TIMEOUT_MS,
): Promise<ShellRegistry> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    // The race covers the body too, and a fetch that ignores the abort signal.
    const result = await Promise.race([read(fetchImpl, controller.signal), timeout]);
    if (result !== "timeout") return result;
    controller.abort();
    console.warn(`[od-shell] /__od/registry took over ${timeoutMs} ms; starting without products`);
    return EMPTY_REGISTRY;
  } finally {
    clearTimeout(timer);
  }
}

async function read(fetchImpl: Fetch, signal: AbortSignal): Promise<ShellRegistry> {
  try {
    const res = await fetchImpl("/__od/registry", { signal });
    if (!res.ok) return EMPTY_REGISTRY;
    return parsePublicRegistry(await res.json());
  } catch {
    return EMPTY_REGISTRY;
  }
}

/**
 * Reads the gateway's payload defensively. A payload without a `products` list of named
 * entries is unusable and gives the empty registry. Otherwise each part is checked on its
 * own: entries whose name is not a product name (so not a safe path segment), is reserved
 * (`RESERVED_PRODUCT_NAMES`: the gateway refuses those, so one here is not from it) or repeats
 * an earlier one are dropped, as are feature values other than booleans, a `home` that is not
 * an in-app path and links `isRegistryLink` refuses.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export function parsePublicRegistry(value: unknown): ShellRegistry {
  if (!isObject(value) || !Array.isArray(value.products)) return EMPTY_REGISTRY;
  const entries = value.products;
  if (!entries.every((entry) => isObject(entry) && typeof entry.name === "string")) {
    return EMPTY_REGISTRY;
  }
  const registry: ShellRegistry = { products: [] };
  const names = new Set<string>();
  for (const { name, features } of entries as { name: string; features?: unknown }[]) {
    if (!isProductName(name) || RESERVED_PRODUCT_NAMES.has(name) || names.has(name)) continue;
    names.add(name);
    const switches = pick(features, (v): v is boolean => typeof v === "boolean");
    registry.products.push(switches ? { name, features: switches } : { name });
  }
  if (isInAppPath(value.home)) registry.home = value.home;
  const links = pick(value.links, isRegistryLink);
  if (links) registry.links = links;
  return { ...registry, ...readShellRuntimeSettings(value, isInAppPath).settings };
}

/** The gateway's rule for a value `links` may hold: an in-app path or an `https:` URL. */
function isRegistryLink(value: unknown): value is string {
  return isInAppPath(value) || (typeof value === "string" && /^https:\/\/[^/\\]/.test(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pick<T>(value: unknown, keep: (v: unknown) => v is T): Record<string, T> | undefined {
  if (!isObject(value)) return undefined;
  const out: Record<string, T> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key !== "__proto__" && keep(entry)) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
