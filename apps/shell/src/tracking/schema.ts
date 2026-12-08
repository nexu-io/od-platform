import snapshotUrl from "../../../../registry/tracking/motion-studio.jsonl?url";
import { readStaticAsset } from "../service.ts";
import { shellEvents } from "./shell-schema.ts";
import { parseEventSpecs } from "./schema-validation.ts";

/** @internal Exported for its cache and retry tests. */
export function createStudioSchema(read: () => Promise<string | undefined>) {
  let pending: Promise<ReturnType<typeof parseEventSpecs> | undefined> | undefined;
  let retryAt = 0;
  return () => {
    if (Date.now() < retryAt) return Promise.resolve(undefined);
    pending ??= read()
      .then((snapshot) => snapshot && new Map([...parseEventSpecs(snapshot), ...shellEvents]))
      .catch(() => {
        // fail-open: an unavailable schema drops optional product telemetry.
        return undefined;
      })
      .then((events) => {
        if (events) return events;
        pending = undefined;
        retryAt = Date.now() + 30_000;
        return undefined;
      });
    return pending;
  };
}

export const loadStudioEvents = createStudioSchema(() => readStaticAsset(snapshotUrl));
