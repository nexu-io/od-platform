import type { Tracert } from "@powerformer/tracert";
import type { createPersistence } from "../storage/persistence.ts";
import type { TracertConfig } from "./config.ts";
import type { StudioEvent } from "./posthog.ts";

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
    transport: { batchSize: 16, maxQueueSize: 64, timeoutMs: 1_000 },
    beforeSend(draft) {
      if (!allowed()) return null;
      const { deviceId, userId } = identity();
      return {
        ...draft,
        identity: { ...draft.identity, anonymousId: deviceId, deviceId, userId },
      };
    },
  });
  if (client.getDiagnostics().consent !== "granted") client.setConsent("granted");
  return client;
}

export function captureTracert(client: Tracert, product: string, event: StudioEvent) {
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
  return client.capture(event.event, event.properties, {
    uuid: event.event_id,
    timestamp: new Date(event.occurred_at),
  });
}
