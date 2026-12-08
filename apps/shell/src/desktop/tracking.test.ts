import { expect, it, vi } from "vitest";
import { persistence } from "../session/session.fixture.ts";
import { createTracking } from "../tracking/tracking.ts";
import type { DesktopHost } from "./host.ts";
import { syncDesktopConsent } from "./tracking.ts";

it.each([true, false])(
  "syncs native privacy without enabling or recording events at startup (%s)",
  async (initial) => {
    const storage = persistence();
    const tracking = createTracking(undefined, storage);
    if (!initial) tracking.setConsent(false);
    const invoke = vi.fn<DesktopHost["invoke"]>(async () => ({ ok: true }));
    const host: DesktopHost = { hasMethod: () => true, invoke, subscribe: () => undefined };
    const stop = syncDesktopConsent(host, tracking);
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(initial ? 0 : 1);
    expect(invoke.mock.calls).toEqual(
      initial ? [] : [["telemetry", "setEnabled", { enabled: false }]],
    );

    tracking.setConsent(!initial);
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith("telemetry", "setEnabled", { enabled: !initial }),
    );
    tracking.syncConsent();
    expect(invoke).toHaveBeenCalledTimes(initial ? 1 : 2);
    stop?.();
  },
);
