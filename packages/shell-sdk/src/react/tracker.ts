/**
 * Analytics adapters with the signatures products used with the shell's tracking module:
 * `track` (fire and forget, resolves to a receipt), `send` (returns nothing) and `flush`.
 *
 * Events go to `tracking@1`; the shell adds the product id, device id and identity, and decides
 * whether tracking is on. A product keeps its event names, its property rules and its typing:
 * `createTracker<Events>()` takes the product's event → properties map as a type argument.
 */
import type { JsonObject, MountContext, UniversalHostBridge } from "@opendesignai/contracts";
import { coreClients, type CoreClients } from "./core-clients.ts";

/**
 * How `track` ended:
 *
 * - `queued`: the shell accepted the event.
 * - `disabled`: tracking is off (consent, Do Not Track); not an error.
 * - `invalid`: the shell refused the event (`INVALID_PARAMS`), e.g. properties that are not JSON.
 * - `duplicate`: the shell already had this event (`CONFLICT`).
 * - `full`: the shell is busy or its queue is full (`BUSY`, `QUOTA_EXCEEDED`).
 * - `config_unavailable`: no shell to send to: the tracker is not connected, mounts with
 *   different bridges are connected to it at once (see `Tracker.connect`), the shell lacks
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
 * call failed), `disabled` (no shell, mounts with different bridges connected at once, or the
 * shell lacks `tracking@1`). `empty` is never returned through the bridge; it stays in the type
 * for code written against older receipts.
 */
export type FlushReceipt = "accepted" | "retry" | "drop" | "disabled" | "empty";

/** A product's events: event name → its properties. */
export type TrackedEvents = Record<string, object>;

export interface Tracker<Events extends TrackedEvents> {
  /**
   * Sends events from now on through this mount's bridge; call it in `mount()` and the returned
   * function in `unmount()`. Before that, `track` resolves to `config_unavailable`.
   *
   * Each mount gets its own connection, and disconnecting one never affects another. While
   * every connected mount has the same bridge, calls go to it. Mounts with different bridges at
   * once (an overlapping remount, several instances of the product) leave a call no way to say
   * which mount it comes from, so the tracker sends nothing (`config_unavailable`, `disabled`)
   * and reports it with `console.error` until one bridge is left. A product that runs several
   * mounts at once creates one tracker per mount.
   */
  connect: (context: Pick<MountContext, "bridge">) => () => void;
  /** Sends an event; never rejects. */
  track: <E extends keyof Events>(event: E, properties: Events[E]) => Promise<TrackReceipt>;
  /** Sends an event and returns nothing: reporting never interrupts the page. */
  send: <E extends keyof Events>(event: E, properties: Events[E]) => void;
  /** Asks the shell to send queued events now, e.g. before navigating away; never rejects. */
  flush: () => Promise<FlushReceipt>;
}

/** One mount's connection: its bridge, and the `tracking@1` client calls go through. */
interface Connection {
  bridge: UniversalHostBridge;
  tracking: CoreClients["tracking"];
}

/**
 * Creates the product's tracker. Create it once, connect it in `mount()`, and export its
 * methods under the names the product's code imports:
 *
 * ```ts
 * export const tracker = createTracker<ProductEvents>();
 * export const { track, send, flush } = tracker;
 * ```
 *
 * The exported functions know no mount: they serve whichever mounts are connected, as long as
 * those share one bridge (see `connect`).
 */
export function createTracker<Events extends TrackedEvents>(): Tracker<Events> {
  /** The connected mounts, oldest first. */
  const connections: Connection[] = [];
  /** Whether the current conflict between bridges has been reported. */
  let reported = false;

  const bridges = (): number => new Set(connections.map((connection) => connection.bridge)).size;

  /**
   * The client a call goes through: the one bridge every connected mount shares. Null when no
   * mount is connected, or when mounts with different bridges are, which is reported once.
   */
  const target = (call: string): Connection["tracking"] | null => {
    const count = bridges();
    if (count <= 1) return connections.at(-1)?.tracking ?? null;
    if (!reported) {
      reported = true;
      console.error(
        `createTracker: ${call} was not sent: ${count} mounts with different bridges are connected to one tracker, and a call cannot say which mount it comes from. Nothing is sent until one bridge is left; a product that runs several mounts at once creates one tracker per mount.`,
      );
    }
    return null;
  };

  const track = async <E extends keyof Events>(
    event: E,
    properties: Events[E],
  ): Promise<TrackReceipt> => {
    const tracking = target(`track("${String(event)}")`);
    if (!tracking) return "config_unavailable";
    // The bridge checks that properties are JSON and answers INVALID_PARAMS otherwise.
    const result = await tracking.track({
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
      const connection: Connection = { bridge, tracking: coreClients(bridge).tracking };
      connections.push(connection);
      return () => {
        const index = connections.indexOf(connection);
        if (index === -1) return;
        connections.splice(index, 1);
        if (bridges() <= 1) reported = false;
      };
    },
    track,
    send: <E extends keyof Events>(event: E, properties: Events[E]): void => {
      void track(event, properties);
    },
    flush: async (): Promise<FlushReceipt> => {
      const tracking = target("flush()");
      if (!tracking) return "disabled";
      const result = await tracking.flush();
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
