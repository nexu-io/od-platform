import { isPlainObject, type BillingSummary, type TrackEvent } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";
import { billingEvent } from "./telemetry.ts";

const key = "billing.pending-checkout";
const lifetime = 30 * 60_000;

type Scope = { accountId: string; workspaceId: string };

type Pending = {
  at: number;
  product: string;
  fields: Record<string, unknown>;
  scope: Scope | undefined;
};

function readScope(value: unknown): Scope | undefined {
  if (
    isPlainObject(value) &&
    typeof value.accountId === "string" &&
    typeof value.workspaceId === "string"
  ) {
    return { accountId: value.accountId, workspaceId: value.workspaceId };
  }
}

export function checkoutReturn(options: {
  storage: ReturnType<typeof createPersistence>["shell"];
  currentScope(): Scope | undefined;
  summary(): Promise<{ billing: BillingSummary; unchanged: boolean } | undefined>;
  summaryChanged(billing: BillingSummary): void;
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
        return {
          at: value.at,
          product: value.product,
          fields: value.fields,
          scope: readScope(value.scope),
        };
      }
    } catch {
      return previous;
    }
  }

  function sameOwner(expected: Scope) {
    const current = options.currentScope();
    return (
      current?.accountId === expected.accountId && current.workspaceId === expected.workspaceId
    );
  }

  async function refresh(onReturn = false) {
    const checkout = take();
    if (!checkout || Date.now() - checkout.at >= lifetime) return false;
    if (onReturn && checkout.scope && !sameOwner(checkout.scope)) return true;
    const result = await options.summary();
    if (!result) return true;
    options.catalogChanged();
    if (!checkout.scope || !sameOwner(checkout.scope)) return true;
    const { billing, unchanged } = result;
    if (unchanged) options.summaryChanged(billing);
    const plan = billing.plan;
    const success = billing.available && plan && plan !== "cloud" && plan !== "unknown";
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
    return true;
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
    refresh,
    start(watchVisibility: boolean) {
      void refresh();
      if (!watchVisibility) return;
      const onReturn = () => {
        if (document.visibilityState === "visible") void refresh(true);
      };
      document.addEventListener("visibilitychange", onReturn);
      window.addEventListener("focus", onReturn);
    },
  };
}
