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
   * when it points into a product that is not enabled, `/` leads to the first enabled product
   * that can load, else the first enabled product.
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
  /**
   * The enabled products. `features` are the entry's switches (`RegistryEntry.features`), JSON
   * booleans only; absent when the product has none.
   */
  products: { name: string; features?: Record<string, boolean> }[];
  home?: string;
  links?: Record<string, string>;
}

/**
 * Names no product may have (§1.4), each with the reason: a product lives at `/<name>`, so its
 * name must not be the first segment of a URL the gateway or the shell answers itself, or a
 * namespace the platform keeps. The gateway refuses a registry file that lists a product under
 * one of them; the shell drops such an entry from `/__od/registry`. `__od` cannot pass as a
 * product name anyway; it is listed to keep the list complete.
 */
export const RESERVED_PRODUCT_NAMES: ReadonlyMap<string, string> = new Map([
  ["__od", "the gateway's /__od/registry"],
  ["api", "the gateway's /api/<product>/* routes"],
  ["healthz", "the gateway's /healthz"],
  ["assets", "the shell's built files, /assets/*"],
  ["settings", "the shell's settings pages, /settings/*"],
  ["shell", "the shell's event and message namespace"],
  ["common", "the platform's common message namespace"],
]);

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
  const result: PublicRegistry = {
    products: enabledProducts(registry).map(({ name, features }) => {
      const switches = pick(features, (entry): entry is boolean => typeof entry === "boolean");
      return switches ? { name, features: switches } : { name };
    }),
  };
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
