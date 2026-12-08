import snapshot from "../../../../registry/tracking/motion-studio.jsonl?raw";
import { shellEvents } from "./shell-schema.ts";
import { parseEventSpecs } from "./schema-validation.ts";

export const studioEvents = new Map([...parseEventSpecs(snapshot), ...shellEvents]);
