import { isPlainObject, type BillingSummary, type TrackEvent } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";
import { billingEvent } from "./telemetry.ts";

const key = "billing.pending-checkout";
const lifetime = 30 * 60_000;

type Pending = {
  at: number;
  product: string;
  fields: Record<string, unknown>;
};

export function checkoutReturn(options: {
  storage: ReturnType<typeof createPersistence>["shell"];
  summary(): Promise<BillingSummary>;
  catalogChanged(): void;
  track(product: string, event: TrackEvent): void;
}) {
  const { storage } = options;
  let pending: Pending | undefined;

  function take() {
    const previous = pending;
    pending = undefined;
    try {
      const saved = storage.get(key, "session");
      if (saved === null) return previous;
      storage.remove(key, "session");
      if (previous) return previous;
      const value: unknown = JSON.parse(saved);
      if (
        isPlainObject(value) &&
        typeof value.at === "number" &&
        typeof value.product === "string" &&
        isPlainObject(value.fields)
      ) {
        return { at: value.at, product: value.product, fields: value.fields };
      }
    } catch {
      return previous;
    }
  }

  async function refresh() {
    const checkout = take();
    if (!checkout || Date.now() - checkout.at >= lifetime) return;
    const summary = await options.summary();
    options.catalogChanged();
    const plan = summary.plan;
    const success = summary.available && plan && plan !== "cloud" && plan !== "unknown";
    options.track(
      checkout.product,
      billingEvent(
        "entitlement_refresh_result",
        { outcome: success ? "success" : "failure" },
        {
          ...checkout.fields,
          plan_before: checkout.fields.user_plan,
          plan_after: success ? plan : undefined,
        },
      ),
    );
  }

  return {
    remember(checkout: Pending) {
      pending = checkout;
      try {
        storage.set(key, JSON.stringify(checkout), "session");
      } catch {
        // fail-open: the in-page copy still works when browser storage is unavailable.
      }
    },
    discard: take,
    start() {
      void refresh();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") void refresh();
      });
    },
  };
}
