import snapshot from "../../../../registry/tracking/motion-shell.jsonl?raw";
import source from "../../../../registry/tracking/motion-source.json" with { type: "json" };
import { parseEventSpecs, type Properties } from "./schema-validation.ts";

export const shellEvents = parseEventSpecs(snapshot);

const cloudEvents = new Set(source.cloudEvents);
const blockedAreas = new Set(source.blockedSurfaceAreas);

export function allowedInCloud(event: string, properties: Properties): boolean {
  return (
    cloudEvents.has(event) &&
    !(event === "surface_view" && blockedAreas.has(String(properties.area)))
  );
}
