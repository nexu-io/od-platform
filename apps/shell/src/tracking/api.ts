import { shellFetch } from "@opendesignai/shell-sdk";
import { parseTrackingConfig, servicePath } from "./config.ts";
import type { StudioEvent } from "./posthog.ts";

export interface DiagnosticEvent {
  time: string;
  kind: string;
  message: string;
  stack: string;
}

export function trackingApi(prefix: string | undefined, request: typeof fetch = shellFetch) {
  const tracking = servicePath(prefix, "/tracking");
  const diagnostics = servicePath(prefix, "/diagnostics/events");
  const get = (url: string, signal: AbortSignal) =>
    request(url, {
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
    });
  const post = (url: string, body: object, signal: AbortSignal, timeout: number) =>
    request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });

  return {
    configured: tracking !== undefined,
    async configuration(signal: AbortSignal) {
      if (!tracking) return null;
      const response = await get(tracking, signal);
      return response.ok ? parseTrackingConfig(await response.json()) : null;
    },
    async sendEvents(events: readonly StudioEvent[], deviceId: string, signal: AbortSignal) {
      if (!tracking) return "drop";
      const response = await post(tracking, { device_id: deviceId, events }, signal, 1_000);
      if (response.status === 429 || response.status >= 500) return "retry";
      return response.ok ? "sent" : "drop";
    },
    async sendDiagnostics(errors: readonly DiagnosticEvent[], signal: AbortSignal) {
      if (!diagnostics) return false;
      return (await post(diagnostics, { errors }, signal, 2_000)).ok;
    },
  };
}
