import legacy from "../../../../registry/tracking/legacy-delivery.json" with { type: "json" };
import type { Properties } from "./schema.ts";

// @temporary legacy-tracking-policy
const legacyProducts = new Set(legacy.products);
const cloudEvents = new Set(legacy.cloudEvents);
const blockedAreas = new Set(legacy.blockedSurfaceAreas);

export function defaultEntrypoint(product: string, shellEvent: boolean) {
  return shellEvent || legacyProducts.has(product) ? legacy.entrypoint : product;
}

export function allowedInCloud(
  product: string,
  shellEvent: boolean,
  event: string,
  properties: Properties,
) {
  if (!shellEvent && !legacyProducts.has(product)) return true;
  return (
    cloudEvents.has(event) &&
    !(event === "surface_view" && blockedAreas.has(String(properties.area)))
  );
}
