/**
 * Analytics adapters with the signatures products used with the shell's tracking module:
 * `track` (fire and forget, resolves to a receipt), `send` (returns nothing) and `flush`.
 *
 * Events go to `tracking@1`; the shell adds the product id, device id and identity, and decides
 * whether tracking is on. A product keeps its event names, its property rules and its typing:
 * `createTracker<Events>()` takes the product's event → properties map as a type argument.
 */
import type { JsonObject, MountContext } from "@open-design/contracts";
import { createShellSdk, type ShellSdk } from "../index.ts";

/**
 * How `track` ended:
 *
 * - `queued`: the shell accepted the event.
 * - `disabled`: tracking is off (consent, Do Not Track); not an error.
 * - `invalid`: the shell refused the event (`INVALID_PARAMS`), e.g. properties that are not JSON.
 * - `duplicate`: the shell already had this event (`CONFLICT`).
 * - `full`: the shell is busy or its queue is full (`BUSY`, `QUOTA_EXCEEDED`).
 * - `config_unavailable`: no shell to send to: the tracker is not connected, the shell lacks
 *   `tracking@1`, or the call failed.
 */
export type TrackReceipt =
  | "config_unavailable"
  | "disabled"
  | "invalid"
  | "duplicate"
  | "full"
  | "queued";

/**
 * How `flush` ended: `accepted` (sent), `retry` (the shell is busy or timed out), `drop` (the
 * call failed), `disabled` (no shell, or it lacks `tracking@1`). `empty` is never returned
 * through the bridge; it stays in the type for code written against older receipts.
 */
export type FlushReceipt = "accepted" | "retry" | "drop" | "disabled" | "empty";

/** A product's events: event name → its properties. */
export type TrackedEvents = Record<string, object>;

export interface Tracker<Events extends TrackedEvents> {
  /**
   * Sends events from now on through this mount's bridge; call it in `mount()` and the returned
   * function in `unmount()`. Before that, `track` resolves to `config_unavailable`.
   */
  connect: (context: Pick<MountContext, "bridge">) => () => void;
  /** Sends an event; never rejects. */
  track: <E extends keyof Events>(event: E, properties: Events[E]) => Promise<TrackReceipt>;
  /** Sends an event and returns nothing: reporting never interrupts the page. */
  send: <E extends keyof Events>(event: E, properties: Events[E]) => void;
  /** Asks the shell to send queued events now, e.g. before navigating away; never rejects. */
  flush: () => Promise<FlushReceipt>;
}

/**
 * Creates the product's tracker. Create it once, connect it in `mount()`, and export its
 * methods under the names the product's code imports:
 *
 * ```ts
 * export const tracker = createTracker<ProductEvents>();
 * export const { track, send, flush } = tracker;
 * ```
 */
export function createTracker<Events extends TrackedEvents>(): Tracker<Events> {
  let connected: ShellSdk | null = null;

  const track = async <E extends keyof Events>(
    event: E,
    properties: Events[E],
  ): Promise<TrackReceipt> => {
    if (!connected) return "config_unavailable";
    // The bridge checks that properties are JSON and answers INVALID_PARAMS otherwise.
    const result = await connected.tracking.track({
      event: String(event),
      properties: properties as unknown as JsonObject,
    });
    if (result.ok) return result.data.accepted ? "queued" : "disabled";
    switch (result.error.code) {
      case "INVALID_PARAMS":
        return "invalid";
      case "CONFLICT":
        return "duplicate";
      case "BUSY":
      case "QUOTA_EXCEEDED":
        return "full";
      default:
        return "config_unavailable";
    }
  };

  return Object.freeze({
    connect: ({ bridge }: Pick<MountContext, "bridge">) => {
      const sdk = createShellSdk(bridge, []);
      connected = sdk;
      return () => {
        if (connected === sdk) connected = null;
      };
    },
    track,
    send: <E extends keyof Events>(event: E, properties: Events[E]): void => {
      void track(event, properties);
    },
    flush: async (): Promise<FlushReceipt> => {
      if (!connected) return "disabled";
      const result = await connected.tracking.flush();
      if (result.ok) return "accepted";
      switch (result.error.code) {
        case "UNSUPPORTED":
          return "disabled";
        case "BUSY":
        case "TIMEOUT":
          return "retry";
        default:
          return "drop";
      }
    },
  });
}
