/**
 * How a shell binds one product's bridge, read from its manifest: which id the product goes by
 * in each place the platform names it (docs/contract.md §1.4, product identity).
 *
 * The defaults here are pending owner confirmation, chiefly whether the product id is the short
 * `motion` or `openmotion`. This function is the one place they live.
 */
import { DEFAULT_STORAGE_SCHEMA_VERSION } from "./capabilities/storage.ts";
import type { ProductManifest } from "./manifest.ts";

export interface ProductBinding {
  /**
   * The product id: registry key, `HostInfo.product`, `data-od-product`, the storage prefix
   * and the event namespace. The manifest `name`.
   */
  product: string;
  /** Where the gateway forwards the product's API: `od.service.prefix`, else `/api/<name>`. */
  servicePrefix: string;
  /** Product id the shell adds to analytics events: `od.tracking.product`, else `name`. */
  trackingProduct: string;
  /** Schema version in the product's storage keys: `od.storage.schemaVersion`, else 1. */
  storageSchemaVersion: number;
}

export function productBinding(manifest: ProductManifest): ProductBinding {
  const product = manifest.name;
  return {
    product,
    servicePrefix: manifest.od.service?.prefix ?? `/api/${product}`,
    trackingProduct: manifest.od.tracking?.product ?? product,
    storageSchemaVersion: manifest.od.storage?.schemaVersion ?? DEFAULT_STORAGE_SCHEMA_VERSION,
  };
}
