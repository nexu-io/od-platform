import { hostErr, hostOk, isPlainObject, provideCapability } from "@opendesignai/contracts";
import type { Tracert } from "@powerformer/tracert";
import type { createPersistence } from "../storage/persistence.ts";
import { trackingApi } from "./api.ts";
import { browserDiagnostics } from "./browser-diagnostics.ts";
import type { TrackingConfig } from "./config.ts";
import { posthogQueue, type StudioEvent } from "./posthog.ts";
import { loadStudioEvents } from "./schema.ts";
import { matchesEventSpec } from "./schema-validation.ts";
import { allowedInCloud, shellEvents } from "./shell-schema.ts";
import { captureTracert, initializeTracert } from "./tracert.ts";

export const CONSENT_KEY = "tracking-consent";
const DEVICE_KEY = "device-id";
const REAUTH_DEVICE_KEY = "reauth-device";
const TRACERT_LINK_KEY = "tracert-link";
const deviceFormat = /^[A-Za-z0-9._-]{8,128}$/;
const deviceEncoder = new TextEncoder();

export function createTracking(
  prefix: string | undefined,
  storage: ReturnType<typeof createPersistence>["shell"],
  posthogProduct?: string,
  diagnosticsAllowed: () => boolean = () => true,
) {
  const api = trackingApi(prefix);
  let config: TrackingConfig | null = null;
  let loading: Promise<void> | undefined;
  let retryAt = 0;
  let controller: AbortController | undefined;
  let tracert: Tracert | null = null;
  let linkAttempted = false;
  let device: string | undefined;
  let userId: string | null = null;
  let localConsent: boolean | undefined;
  let generation = 0;
  const consentListeners = new Set<() => void>();

  function getDeviceId(): string {
    if (device) return device;
    try {
      const stored = storage.get(DEVICE_KEY)?.trim();
      if (stored && deviceFormat.test(stored)) return (device = stored);
      device ??= crypto.randomUUID();
      storage.set(DEVICE_KEY, device);
    } catch {
      device ??= crypto.randomUUID();
    }
    return device;
  }

  function consent() {
    if (localConsent !== undefined) return localConsent;
    try {
      return storage.get(CONSENT_KEY) !== "off";
    } catch {
      // fail-open: an unavailable preference uses the unset default.
      return true;
    }
  }

  function allowed() {
    return (typeof navigator === "undefined" || navigator.doNotTrack !== "1") && consent();
  }

  const queue = posthogQueue(api.sendEvents, () => allowed() && config?.posthogEnabled === true);
  const diagnostics = browserDiagnostics(api, () => diagnosticsAllowed() && allowed());

  function discard() {
    generation += 1;
    queue.reset();
    tracert?.destroy();
    tracert = null;
    linkAttempted = false;
  }

  function syncConsent() {
    if (!allowed()) {
      controller?.abort();
      discard();
      diagnostics.discard();
    }
    for (const listener of consentListeners) listener();
  }

  function setConsent(value: boolean) {
    try {
      storage.set(CONSENT_KEY, value ? "on" : "off");
      localConsent = undefined;
    } catch {
      localConsent = value;
    }
    syncConsent();
  }

  function setIdentity(nextUserId: string | null, source: "local" | "peer" | "reset" = "local") {
    const next = nextUserId?.trim() || null;
    if (source === "peer") {
      const previousDevice = device;
      device = undefined;
      if (next === userId && (!previousDevice || getDeviceId() === previousDevice)) return;
      discard();
    } else {
      if (next === userId && source !== "reset") return;
      if (userId !== null || source === "reset") {
        discard();
        device = crypto.randomUUID();
        try {
          storage.set(DEVICE_KEY, device);
          storage.remove(TRACERT_LINK_KEY);
        } catch {
          // fail-open: keep using the rotated id in this page.
        }
      }
    }
    userId = next;
    if (next) {
      try {
        const pending = storage.get(REAUTH_DEVICE_KEY);
        if (pending && pending === getDeviceId()) storage.remove(REAUTH_DEVICE_KEY);
      } catch {
        // fail-open: an unavailable reauth marker must not prevent sign-in.
      }
    }
  }

  function expireIdentity() {
    setIdentity(null, "peer");
    try {
      if (storage.get(REAUTH_DEVICE_KEY) === getDeviceId()) return;
    } catch {
      // fail-open: storage failure needs a fresh in-memory device.
    }
    setIdentity(null, "reset");
    try {
      storage.set(REAUTH_DEVICE_KEY, getDeviceId());
    } catch {
      // fail-open: the reauthentication flow can still use the rotated in-memory ID.
    }
  }

  function claimTracertLink(account: string) {
    if (linkAttempted) return;
    linkAttempted = true;
    const id = getDeviceId();
    const pending = JSON.stringify([id, account, false]);
    try {
      if (storage.get(DEVICE_KEY) !== id) return;
      const saved = storage.get(TRACERT_LINK_KEY);
      const link: unknown = saved && JSON.parse(saved);
      if (Array.isArray(link) && link[0] === id && (link[1] !== account || link[2] === true))
        return;
      storage.set(TRACERT_LINK_KEY, pending);
    } catch {
      // fail-open: activity capture remains available with an unverified link state.
      return;
    }
    const current = generation;
    return () => {
      if (current !== generation || account !== userId || !allowed()) return;
      try {
        if (storage.get(DEVICE_KEY) === id && storage.get(TRACERT_LINK_KEY) === pending)
          storage.set(TRACERT_LINK_KEY, JSON.stringify([id, account, true]));
      } catch {
        // fail-open: a missing confirmation leaves the link retryable for this account.
      }
    };
  }

  async function readConfig(signal: AbortSignal) {
    try {
      const parsed = await api.configuration(signal);
      if (!signal.aborted) {
        config = parsed;
        if (!parsed) retryAt = Date.now() + 30_000;
      }
    } catch {
      if (!signal.aborted) retryAt = Date.now() + 30_000;
    }
  }

  function ready() {
    if (!api.configured || !allowed()) return;
    if (loading && !controller?.signal.aborted) return loading;
    if (config && (!config.tracert || tracert)) return;
    if (Date.now() < retryAt) return;
    const request = new AbortController();
    controller = request;
    const run = async () => {
      if (!config) await readConfig(request.signal);
      if (config?.tracert && !request.signal.aborted) {
        try {
          const client = await initializeTracert(
            config.tracert,
            () => ({ deviceId: getDeviceId(), userId }),
            () => allowed() && !request.signal.aborted,
            storage,
          );
          if (request.signal.aborted) client?.destroy();
          else tracert = client;
        } catch {
          retryAt = Date.now() + 30_000;
        }
      }
    };
    loading = run().finally(() => {
      if (controller !== request) return;
      loading = undefined;
      controller = undefined;
    });
    return loading;
  }

  async function track(product: string, params: unknown, signal?: AbortSignal) {
    if (signal?.aborted) return hostErr("ABORTED", "Tracking call cancelled");
    if (!api.configured || !allowed()) return hostOk({ accepted: false });
    const current = generation;
    await ready();
    if (signal?.aborted) return hostErr("ABORTED", "Tracking call cancelled");
    if (current !== generation || !allowed() || !config?.enabled)
      return hostOk({ accepted: false });
    if (
      !isPlainObject(params) ||
      typeof params.event !== "string" ||
      Object.keys(params).some((key) => key !== "event" && key !== "properties")
    ) {
      return hostErr("INVALID_PARAMS", "Expected a tracking event");
    }
    const { event, properties = {} } = params;
    let spec = shellEvents.get(event);
    if (!spec) {
      const schema = await loadStudioEvents();
      if (signal?.aborted) return hostErr("ABORTED", "Tracking call cancelled");
      if (!schema || current !== generation || !allowed() || !config?.enabled)
        return hostOk({ accepted: false });
      spec = schema.get(event);
    }
    if (!matchesEventSpec(spec, properties)) {
      return hostErr("INVALID_PARAMS", "Event or properties are outside the tracking schema");
    }
    if (config.allowlistEnabled && !allowedInCloud(event, properties)) {
      return hostOk({ accepted: false });
    }
    const item: StudioEvent = {
      event,
      event_id: crypto.randomUUID(),
      occurred_at: new Date().toISOString(),
      entrypoint: "studio",
      device_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      utc_offset_minutes: -new Date().getTimezoneOffset(),
      properties: { ...properties },
    };
    if (deviceEncoder.encode(JSON.stringify(item)).byteLength > 4_000) {
      return hostErr("INVALID_PARAMS", "Tracking event exceeds the batch size limit");
    }
    // Legacy PostHog receivers stamp every browser batch with their own product.
    const posthogEnabled =
      config.posthogEnabled && (posthogProduct === undefined || posthogProduct === product);
    if (posthogEnabled) {
      const queued = queue.enqueue(item, getDeviceId());
      if (queued === "duplicate") return hostErr("CONFLICT", "Duplicate tracking event");
      if (queued === "full") return hostErr("BUSY", "Tracking queue is full");
      if (queued === "disabled") return hostOk({ accepted: false });
    }
    const captured = tracert
      ? captureTracert(tracert, product, userId, claimTracertLink, item)
      : null;
    if (!posthogEnabled && captured?.status === "dropped" && captured.reason === "QUEUE_FULL") {
      return hostErr("BUSY", "Tracking queue is full");
    }
    return hostOk({ accepted: posthogEnabled || captured?.status === "accepted" });
  }

  async function flushOnHide(signal?: AbortSignal) {
    if (!allowed() || signal?.aborted) {
      syncConsent();
      return;
    }
    // Tracert's own lifecycle listeners already send its queue with Beacon.
    await Promise.all([queue.flush(signal), diagnostics.flush()]);
  }

  async function flush(signal?: AbortSignal) {
    const client = !signal?.aborted && allowed() ? tracert : null;
    await Promise.all([flushOnHide(signal), client?.flush({ timeoutMs: 2_000 })]);
  }

  async function flushBeforeLeaving(trackEvent: (signal: AbortSignal) => Promise<unknown>) {
    const delivery = new AbortController();
    const { signal } = delivery;
    const timeout = Promise.withResolvers<void>();
    const timer = setTimeout(timeout.resolve, 1_000);
    const send = async () => {
      await trackEvent(signal);
      if (!signal.aborted) await flush(signal);
    };
    try {
      await Promise.race([
        send().catch(() => {
          // fail-open: tracking failures must not prevent navigation.
          return undefined;
        }),
        timeout.promise,
      ]);
    } finally {
      clearTimeout(timer);
      delivery.abort();
    }
  }

  return {
    track,
    flush,
    flushBeforeLeaving,
    flushOnHide,
    allowed,
    consent,
    subscribeConsent(listener: () => void) {
      consentListeners.add(listener);
      return () => consentListeners.delete(listener);
    },
    setConsent,
    syncConsent,
    setIdentity,
    expireIdentity,
    getDeviceId,
    diagnostics,
  };
}

export function trackingProvider(
  tracking: Pick<ReturnType<typeof createTracking>, "track" | "flush">,
  product: string,
) {
  return provideCapability("tracking@1", {
    track: (params, { signal }) => tracking.track(product, params, signal),
    async flush(_params, { signal }) {
      await tracking.flush(signal);
      return hostOk(null);
    },
  });
}
