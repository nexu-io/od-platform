/**
 * Shared contract between the od-platform shell and openX product apps.
 *
 * B0 ships only the envelope: the manifest shape, capability ids and the
 * product registry. B1 replaces this with the versioned contract described in
 * the architecture plan (section 4.3), including the host bridge and error codes.
 */

/** A capability is a name plus a major version, e.g. `session@1`. */
export type CapabilityId = `${string}@${number}`;

export interface ProductManifest {
  specVersion: string;
  name: string;
  version: string;
  od: {
    kind: "product";
    capabilities: CapabilityId[];
    optionalCapabilities?: CapabilityId[];
  };
}

/** One product as the platform knows it. A product without `serviceUrl` is disabled. */
export interface RegistryEntry {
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

const CAPABILITY_PATTERN = /^([a-z][a-z0-9-]*)@([1-9][0-9]*)$/;
const PRODUCT_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

export function parseCapabilityId(id: string): { name: string; major: number } | null {
  const match = CAPABILITY_PATTERN.exec(id);
  if (!match?.[1] || !match[2]) return null;
  return { name: match[1], major: Number(match[2]) };
}

export function isProductName(name: string): boolean {
  return PRODUCT_NAME_PATTERN.test(name);
}

/** Products are enabled exactly when a service URL is configured for them. */
export function enabledProducts(registry: ProductRegistry): RegistryEntry[] {
  return registry.products.filter((product) => Boolean(product.serviceUrl));
}

export function toPublicRegistry(registry: ProductRegistry): PublicRegistry {
  return { products: enabledProducts(registry).map(({ name }) => ({ name })) };
}

export function isProductManifest(value: unknown): value is ProductManifest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ProductManifest>;
  if (typeof candidate.name !== "string" || !isProductName(candidate.name)) return false;
  if (typeof candidate.specVersion !== "string" || typeof candidate.version !== "string")
    return false;
  const od = candidate.od;
  if (!od || od.kind !== "product" || !Array.isArray(od.capabilities)) return false;
  const optional = od.optionalCapabilities ?? [];
  return [...od.capabilities, ...optional].every((id) => parseCapabilityId(id) !== null);
}
