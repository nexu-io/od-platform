import type { createTracking } from "../tracking/tracking.ts";
import type { DesktopHost } from "./host.ts";

export function syncDesktopConsent(host: DesktopHost, tracking: ReturnType<typeof createTracking>) {
  if (!host.hasMethod("telemetry", "setEnabled")) return;
  let enabled = tracking.allowed();
  let pending = Promise.resolve<unknown>(undefined);
  const send = (value: boolean) => {
    pending = pending.then(() => host.invoke("telemetry", "setEnabled", { enabled: value }));
  };
  if (!enabled) send(false);
  return tracking.subscribeConsent(() => {
    const next = tracking.allowed();
    if (next === enabled) return;
    enabled = next;
    send(enabled);
  });
}
