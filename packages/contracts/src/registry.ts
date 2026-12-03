/** The product registry: which products an environment knows and where their services run. */

/** One product as the platform knows it. A product without `serviceUrl` is disabled. */
export interface RegistryEntry {
  /** The product's manifest `name`; the gateway forwards `/api/<name>/*` to `serviceUrl`. */
  name: string;
  serviceUrl?: string;
}

export interface ProductRegistry {
  products: RegistryEntry[];
}

/** What the gateway exposes to the browser: enabled products only, no service URLs. */
export interface PublicRegistry {
  products: { name: string }[];
}

/** Products are enabled exactly when a service URL is configured for them. */
export function enabledProducts(registry: ProductRegistry): RegistryEntry[] {
  return registry.products.filter((product) => Boolean(product.serviceUrl));
}

export function toPublicRegistry(registry: ProductRegistry): PublicRegistry {
  return { products: enabledProducts(registry).map(({ name }) => ({ name })) };
}
