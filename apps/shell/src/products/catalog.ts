/**
 * The products this shell shows: the registry's enabled products, merged with their sources.
 *
 * - A product is shown only when the registry enables it. A package built into the shell but
 *   not enabled in this environment stays hidden (B5: removing a service URL removes the
 *   product's navigation and route).
 * - An enabled product with no source, or whose manifest negotiation refuses, still gets its
 *   route; the route shows a notice and no other product is affected.
 * - A valid manifest without `od.app` has no user interface: no route, no navigation.
 */
import { studioGame, studioMotion, studioHref } from "../../../../registry/studio.ts";
import {
  negotiate,
  productBasePath,
  productBinding,
  type HostOffer,
  type NegotiationResult,
  type ProductManifest,
  type ProductNavLink,
} from "@opendesignai/contracts";
import type { ProductLoader, ProductSource, RegistryProduct } from "./sources.ts";

export interface ShellProduct {
  name: string;
  basePath: string;
  /** The registry's switches for this product, passed as `MountContext.env.features`. */
  features: Readonly<Record<string, boolean>>;
  source: ProductSource | undefined;
  negotiation: NegotiationResult | undefined;
  /** The manifest, when it is valid and names this product. */
  manifest: ProductManifest | undefined;
}

export function buildCatalog(
  products: readonly RegistryProduct[],
  loaders: readonly ProductLoader[],
  offer: HostOffer,
): ShellProduct[] {
  return products.flatMap((entry) => {
    const source = loaders.map((loader) => loader.sourceFor(entry)).find(Boolean);
    const negotiation = source ? negotiate(source.manifest, offer) : undefined;
    const valid = negotiation && negotiation.problems.length === 0;
    const manifest = valid ? (source?.manifest as ProductManifest) : undefined;
    if (manifest && !manifest.od.app) return [];
    return [
      {
        name: entry.name,
        basePath: productBasePath(entry.name),
        features: { ...entry.features },
        source,
        negotiation,
        manifest: manifest?.name === entry.name ? manifest : undefined,
      },
    ];
  });
}

/** True when the product's code can be loaded: it has a source and negotiation accepts it. */
export function isLoadable(product: ShellProduct): boolean {
  return Boolean(product.manifest && product.negotiation?.load);
}

/**
 * Text for a locale from a per-locale map (`title_i18n`, `label_i18n`): the exact locale,
 * then the same language (`zh` for `zh-CN`, `zh-CN` for `zh`), then `fallback`.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export function localize(
  texts: Readonly<Record<string, string>> | undefined,
  fallback: string,
  locale: string,
): string {
  if (!texts) return fallback;
  const exact = texts[locale];
  if (exact !== undefined) return exact;
  const language = locale.split("-")[0]?.toLowerCase();
  const near = Object.entries(texts).find(([key]) => key.split("-")[0]?.toLowerCase() === language);
  return near?.[1] ?? fallback;
}

/** The display name (contract §1.4): `title_i18n[locale]`, else `title`, else `name`. */
export function displayName(product: ShellProduct, locale: string): string {
  const manifest = product.manifest;
  return localize(manifest?.title_i18n, manifest?.title ?? product.name, locale);
}

/** The product's navigation entries, labelled for the locale. Empty without a manifest. */
export function navLinks(product: ShellProduct, locale: string): { href: string; label: string }[] {
  if (!product.manifest) return [];
  const owner = [studioGame, studioMotion].find((app) => product.basePath === app.mountBase);
  return productBinding(product.manifest).nav.map((link: ProductNavLink) => ({
    href: owner ? studioHref(link.href, owner.studio) : link.href,
    label: localize(link.label_i18n, link.label, locale),
  }));
}
