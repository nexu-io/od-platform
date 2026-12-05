/**
 * The product registry: one file per environment (`registry/products.json`) saying which
 * products are enabled there, where their services run and the feature switches each product
 * gets. The gateway serves the public part at `/__od/registry`; service URLs never leave it.
 *
 * The file and the payload may hold other fields, the shell's own settings. They belong to the
 * gateway and the shell and are not part of this contract.
 */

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
}

/**
 * What the gateway exposes to the browser about products: the enabled ones and their feature
 * switches. Never service URLs.
 */
export interface PublicRegistry {
  /**
   * The enabled products. `features` are the entry's switches (`RegistryEntry.features`), JSON
   * booleans only; absent when the product has none.
   */
  products: { name: string; features?: Record<string, boolean> }[];
}

/**
 * Names no product may have (§1.4), each with the reason: a product lives at `/<name>`, so its
 * name must not be the first segment of a URL the gateway or the shell answers itself, or a
 * namespace the platform keeps. That includes the prefixes the gateway passes through as is
 * while products move to the platform. `validateManifest` and the manifest JSON Schema refuse a
 * manifest named after one of them; the gateway refuses a registry file that lists a product
 * under one; the shell drops such an entry from `/__od/registry`. `__od` cannot pass as a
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
  ["auth", "the gateway's pass-through of /auth/* during the migration"],
  ["mcp", "the gateway's pass-through of /mcp/* during the migration"],
  ["motion-api", "the gateway's pass-through of /motion-api/* during the migration"],
]);

/** Products are enabled exactly when a service URL is configured for them. */
export function enabledProducts(registry: ProductRegistry): RegistryEntry[] {
  return registry.products.filter((product) => Boolean(product.serviceUrl));
}

/**
 * The public registry, built field by field from an allowlist: nothing else in the file
 * reaches the browser, a misplaced secret included. Feature values that are not booleans are
 * dropped.
 */
export function toPublicRegistry(registry: ProductRegistry): PublicRegistry {
  return {
    products: enabledProducts(registry).map(({ name, features }) => {
      const switches = pick(features, (entry): entry is boolean => typeof entry === "boolean");
      return switches ? { name, features: switches } : { name };
    }),
  };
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
