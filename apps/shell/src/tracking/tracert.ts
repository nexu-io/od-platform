import type { Tracert } from "@powerformer/tracert";
import type { createPersistence } from "../storage/persistence.ts";
import type { TracertConfig } from "./config.ts";
import type { StudioEvent } from "./posthog.ts";

const maxQueueSize = 64;
const queueFull = { status: "dropped", reason: "QUEUE_FULL" } as const;

export async function initializeTracert(
  config: TracertConfig,
  identity: () => { deviceId: string; userId: string | null },
  allowed: () => boolean,
  storage: Pick<ReturnType<typeof createPersistence>["shell"], "removeLegacyTracertConsent">,
) {
  const { Tracert } = await import("@powerformer/tracert");
  if (!allowed()) return null;
  storage.removeLegacyTracertConsent(config.spmA, config.environment);
  const client = new Tracert().init({
    ...config,
    plugins: [],
    identity: { storage: "memory" },
    queueStorage: "memory",
    consent: { initial: "granted" },
    transport: { batchSize: 16, maxQueueSize, timeoutMs: 1_000 },
    beforeSend(draft) {
      if (!allowed()) return null;
      const { deviceId, userId } = identity();
      const previous = draft.previousIdentity;
      return {
        ...draft,
        identity: { ...draft.identity, anonymousId: deviceId, deviceId, userId },
        ...(previous && {
          previousIdentity: { ...previous, anonymousId: deviceId, deviceId },
        }),
      };
    },
  });
  if (client.getDiagnostics().consent !== "granted") client.setConsent("granted");
  return client;
}

export function captureTracert(
  client: Tracert,
  product: string,
  userId: string | null,
  claimLink: (account: string) => (() => void) | undefined,
  event: StudioEvent,
) {
  // Reserve space for identify because the SDK changes identity even if enqueue fails.
  const capacity = userId ? maxQueueSize : maxQueueSize - 1;
  const { size, disabled } = client.getDiagnostics().queue;
  if (size >= capacity) return queueFull;

  client.setContext("runtime", {
    product,
    entrypoint: event.entrypoint,
    runtime: "browser",
    client_type: "web",
    capture_source: "explicit",
    event_schema_version: 1,
    device_timezone: event.device_timezone,
    utc_offset_minutes: event.utc_offset_minutes,
  });
  const confirmLink = userId && !disabled ? claimLink(userId) : undefined;
  if (userId && confirmLink) client.identify(userId);
  const queued = confirmLink ? client.getDiagnostics().queue.size : size;
  const captured =
    queued >= maxQueueSize
      ? queueFull
      : client.capture(event.event, event.properties, {
          uuid: event.event_id,
          timestamp: new Date(event.occurred_at),
        });
  if (confirmLink && queued > size) {
    void client
      .flush({ timeoutMs: 2_000 })
      .then((result) => {
        if (
          result.status === "confirmed" &&
          result.accepted + result.duplicate > 0 &&
          !result.rejected &&
          !result.dropped
        )
          confirmLink();
      })
      .catch(() => {
        // fail-open: an interrupted flush leaves the link retryable.
      });
  }
  return captured;
}
