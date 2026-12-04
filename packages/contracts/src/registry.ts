/**
 * The product registry: one file per environment (`registry/products.json`) saying which
 * products are enabled there, where their services run, the feature switches each product
 * gets, and the shell's own settings for that environment (`home`, `links`).
 *
 * The gateway serves the public part at `/__od/registry`; service URLs never leave it.
 */
import { isInAppPath } from "./paths.ts";

/** One product as the platform knows it. A product without `serviceUrl` is disabled. */
export interface RegistryEntry {
  /** The product's manifest `name`; the gateway forwards `/api/<name>/*` to `serviceUrl`. */
  name: string;
  serviceUrl?: string;
  /**
   * Feature switches for this product in this environment, passed to it as
   * `MountContext.env.features`. Values are JSON booleans; the product that reads a key names
   * it, and an absent key means "off".
   */
  features?: Record<string, boolean>;
}

export interface ProductRegistry {
  products: RegistryEntry[];
  /**
   * Where `/` leads in this environment: an in-app path (`/motion/explore`). Without it, or
   * when it points into a product that is not enabled, `/` leads to the first enabled product.
   */
  home?: string;
  /**
   * Named destinations the shell links to, each an in-app path or an `https:` URL, e.g.
   * `{ "mcpSetup": "/motion/mcp-setup" }`. The shell names the keys it reads.
   */
  links?: Record<string, string>;
}

/**
 * What the gateway exposes to the browser: the enabled products, their feature switches and
 * the shell settings. Never service URLs.
 */
export interface PublicRegistry {
  products: { name: string }[];
  /**
   * Each enabled product's feature switches (`RegistryEntry.features`), by product name. A
   * product without switches has no key. Kept next to `products`, not in its entries, so the
   * published entry type stays as it was.
   */
  productFeatures?: Record<string, Record<string, boolean>>;
  home?: string;
  links?: Record<string, string>;
}

/** Products are enabled exactly when a service URL is configured for them. */
export function enabledProducts(registry: ProductRegistry): RegistryEntry[] {
  return registry.products.filter((product) => Boolean(product.serviceUrl));
}

/** True for a value `links` may hold: an in-app path or an `https:` URL. */
export function isRegistryLink(value: unknown): value is string {
  return isInAppPath(value) || (typeof value === "string" && /^https:\/\/[^/\\]/.test(value));
}

/**
 * The public registry, built field by field from an allowlist: nothing else in the file
 * reaches the browser, a misplaced secret included. Feature values that are not booleans, a
 * `home` that is not an in-app path and links that `isRegistryLink` refuses are dropped.
 */
export function toPublicRegistry(registry: ProductRegistry): PublicRegistry {
  const enabled = enabledProducts(registry);
  const result: PublicRegistry = { products: enabled.map(({ name }) => ({ name })) };
  const productFeatures: Record<string, Record<string, boolean>> = {};
  for (const { name, features } of enabled) {
    const switches = pick(features, (entry): entry is boolean => typeof entry === "boolean");
    if (switches && name !== "__proto__") productFeatures[name] = switches;
  }
  if (Object.keys(productFeatures).length > 0) result.productFeatures = productFeatures;
  if (isInAppPath(registry.home)) result.home = registry.home;
  const links = pick(registry.links, isRegistryLink);
  if (links) result.links = links;
  return result;
}

function pick<T>(
  value: unknown,
  keep: (entry: unknown) => entry is T,
): Record<string, T> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, T> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key !== "__proto__" && keep(entry)) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
