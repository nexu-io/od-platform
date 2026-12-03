import type { PublicRegistry } from "@open-design/contracts";

export const EMPTY_REGISTRY: PublicRegistry = { products: [] };

/**
 * Loads the enabled products from the gateway. The shell must still start when
 * the gateway is unreachable or returns garbage, so every failure falls back to
 * an empty registry (no product navigation, shell pages still work).
 */
export async function loadRegistry(fetchImpl: typeof fetch = fetch): Promise<PublicRegistry> {
  try {
    const res = await fetchImpl("/__od/registry");
    if (!res.ok) return EMPTY_REGISTRY;
    const body: unknown = await res.json();
    return isPublicRegistry(body) ? body : EMPTY_REGISTRY;
  } catch {
    return EMPTY_REGISTRY;
  }
}

function isPublicRegistry(value: unknown): value is PublicRegistry {
  if (typeof value !== "object" || value === null) return false;
  const products = (value as { products?: unknown }).products;
  return (
    Array.isArray(products) &&
    products.every(
      (p) =>
        typeof p === "object" && p !== null && typeof (p as { name?: unknown }).name === "string",
    )
  );
}
