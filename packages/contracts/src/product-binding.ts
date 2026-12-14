/**
 * How a shell binds one product, read from its manifest: the name it goes by in each place
 * the platform names it (docs/contract.md §1.4, product identity), and where it is mounted.
 *
 * The manifest `name` is the product's only id. Everything here derives from it, except the
 * analytics product, which `od.tracking.product` may override to continue an existing series.
 * This module is the one place those rules live.
 */
import { DEFAULT_STORAGE_SCHEMA_VERSION } from "./capabilities/storage.ts";
import type { ProductManifest } from "./manifest.ts";

/** A navigation entry resolved against the product's `basePath`. */
export interface ProductNavLink {
  /** Absolute in-app path, e.g. `/motion/brand-kit`. */
  href: string;
  /** The label's source text; shown when `label_i18n` has no entry for the locale. */
  label: string;
  /** The label per locale, from the manifest's `label_i18n`. */
  label_i18n?: Record<string, string>;
}

export interface ProductBinding {
  /**
   * The product id, the manifest `name`: the registry name, `HostInfo.product`,
   * `data-od-product`, the storage prefix and the event namespace.
   */
  product: string;
  /** The product's one mount point and its `MountContext.basePath`: `productBasePath(name)`. */
  basePath: string;
  /** Where the gateway forwards the product's API: `/api/<name>` (`productApiPrefix`). */
  apiPrefix: string;
  /** Product id the shell adds to analytics events: `od.tracking.product`, else `name`. */
  trackingProduct: string;
  /** Schema version in the product's storage keys: `od.storage.schemaVersion`, else 1. */
  storageSchemaVersion: number;
  /** `od.app.nav`, resolved against `basePath`; empty when the manifest has none. */
  nav: ProductNavLink[];
}

const productMountPaths = new Map([["game", "/studios/game"]]);

/** Mount basename: /studios/game for Game, /<name> for other products. */
export function productBasePath(name: string): string {
  return productMountPaths.get(name) ?? `/${name}`;
}

export function isProductRoute(name: string, pathname: string): boolean {
  const base = productBasePath(name);
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** The path prefix of a product's API on the gateway: `/api/<name>`. */
export function productApiPrefix(name: string): string {
  return `/api/${name}`;
}

/** A path inside a product (`/`, `/brand-kit`) as an absolute in-app path under `basePath`. */
export function resolveProductPath(basePath: string, path: string): string {
  return path === "/" ? basePath : `${basePath}${path}`;
}

export function productBinding(manifest: ProductManifest): ProductBinding {
  const product = manifest.name;
  const basePath = productBasePath(product);
  return {
    product,
    basePath,
    apiPrefix: productApiPrefix(product),
    trackingProduct: manifest.od.tracking?.product ?? product,
    storageSchemaVersion: manifest.od.storage?.schemaVersion ?? DEFAULT_STORAGE_SCHEMA_VERSION,
    nav: (manifest.od.app?.nav ?? []).map(({ path, label, label_i18n }) => ({
      href: resolveProductPath(basePath, path),
      label,
      ...(label_i18n ? { label_i18n: { ...label_i18n } } : {}),
    })),
  };
}
