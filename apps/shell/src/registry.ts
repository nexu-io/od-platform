import {
  isInAppPath,
  isProductName,
  isRegistryLink,
  type PublicRegistry,
} from "@open-design/contracts";

export const EMPTY_REGISTRY: PublicRegistry = { products: [] };

/** How long the shell waits for `/__od/registry` before it starts with no products. */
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
): Promise<PublicRegistry> {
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

async function read(fetchImpl: Fetch, signal: AbortSignal): Promise<PublicRegistry> {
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
 * own: entries whose name is not a product name (so not a safe path segment) or repeats an
 * earlier one are dropped, as are switches of products not in the list, feature values other
 * than booleans, a `home` that is not an in-app path and links `isRegistryLink` refuses.
 */
export function parsePublicRegistry(value: unknown): PublicRegistry {
  if (!isObject(value) || !Array.isArray(value.products)) return EMPTY_REGISTRY;
  if (!value.products.every((entry) => isObject(entry) && typeof entry.name === "string")) {
    return EMPTY_REGISTRY;
  }
  const names = new Set<string>();
  for (const entry of value.products as { name: string }[]) {
    if (isProductName(entry.name)) names.add(entry.name);
  }
  const registry: PublicRegistry = { products: [...names].map((name) => ({ name })) };
  const productFeatures: Record<string, Record<string, boolean>> = {};
  const declared = isObject(value.productFeatures) ? value.productFeatures : {};
  for (const name of names) {
    const switches = Object.hasOwn(declared, name)
      ? pick(declared[name], (v): v is boolean => typeof v === "boolean")
      : undefined;
    if (switches) productFeatures[name] = switches;
  }
  if (Object.keys(productFeatures).length > 0) registry.productFeatures = productFeatures;
  if (isInAppPath(value.home)) registry.home = value.home;
  const links = pick(value.links, isRegistryLink);
  if (links) registry.links = links;
  return registry;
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
