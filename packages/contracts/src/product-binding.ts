/**
 * How a shell binds one product, read from its manifest: the name it goes by in each place
 * the platform names it (docs/contract.md §1.4, product identity).
 *
 * The manifest `name` is the product's only id. Everything here derives from it, except the
 * analytics product, which `od.tracking.product` may override to continue an existing series.
 * This module is the one place those rules live.
 */
import { DEFAULT_STORAGE_SCHEMA_VERSION } from "./capabilities/storage.ts";
import type { ProductManifest } from "./manifest.ts";

export interface ProductBinding {
  /**
   * The product id, the manifest `name`: the registry name, `HostInfo.product`,
   * `data-od-product`, the storage prefix and the event namespace.
   */
  product: string;
  /** Where the gateway forwards the product's API: `/api/<name>` (`productApiPrefix`). */
  apiPrefix: string;
  /** Product id the shell adds to analytics events: `od.tracking.product`, else `name`. */
  trackingProduct: string;
  /** Schema version in the product's storage keys: `od.storage.schemaVersion`, else 1. */
  storageSchemaVersion: number;
}

/** The path prefix of a product's API on the gateway: `/api/<name>`. */
export function productApiPrefix(name: string): string {
  return `/api/${name}`;
}

export function productBinding(manifest: ProductManifest): ProductBinding {
  const product = manifest.name;
  return {
    product,
    apiPrefix: productApiPrefix(product),
    trackingProduct: manifest.od.tracking?.product ?? product,
    storageSchemaVersion: manifest.od.storage?.schemaVersion ?? DEFAULT_STORAGE_SCHEMA_VERSION,
  };
}
