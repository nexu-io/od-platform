/**
 * `tracking@1`: analytics events. The shell adds the product id (`od.tracking.product`, else
 * the product the bridge is bound to), device id and user identity, and drops events when
 * tracking is off (Do Not Track, consent). Products never send their own id. Products own
 * their event names and property rules.
 */
import type { JsonObject } from "../json.ts";
import type { CapabilityDefinition } from "./types.ts";

export type TrackEvent = {
  event: string;
  properties?: JsonObject;
  entrypoint?: string;
};

export type TrackingV1 = {
  methods: {
    /** Fire and forget. `accepted: false` means tracking is off; it is not an error. */
    track: { params: TrackEvent; result: { accepted: boolean } };
    /** Sends queued events now, e.g. before the product navigates away. */
    flush: { params: Record<string, never>; result: null };
  };
  events: Record<string, never>;
};

export const TRACKING_V1: CapabilityDefinition = {
  id: "tracking@1",
  methods: ["track", "flush"],
  events: [],
};
