import { isPlainObject, type BillingSummary } from "@opendesignai/contracts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";
import type { createSession } from "../session/session.ts";
import { billingSummary } from "./summary.ts";

type State = {
  billing: BillingSummary;
  upgradeHandoffEnabled: boolean;
};

const empty: State = { billing: { available: false }, upgradeHandoffEnabled: false };

export function createGameBilling(
  session: ReturnType<typeof createSession>,
  service: string | undefined,
  paired: boolean,
) {
  const url = serviceEndpoint(service, "account/billing");
  const listeners = new Set<() => void>();
  let state = empty;
  let started = false;
  let pending: { refresh: boolean; promise: Promise<State> } | undefined;

  function scope() {
    const { account, busy, loading } = session.snapshot();
    if (
      busy ||
      loading ||
      account.state !== "signed-in" ||
      !account.user?.id ||
      !account.workspace?.id
    )
      return;
    return JSON.stringify([account.user.id, account.workspace.id]);
  }

  function publish(next: State) {
    state = next;
    for (const listener of listeners) listener();
    return next;
  }

  let owner = scope();
  session.subscribe(() => {
    const next = scope();
    if (next === owner) return;
    owner = next;
    pending = undefined;
    publish(empty);
    // The document transport must observe this session change before it can pin the request.
    if (started && owner) queueMicrotask(() => void read());
  });

  function read(refresh = false): Promise<State> {
    if (!owner || owner !== scope()) return Promise.resolve(empty);
    if (pending && (!refresh || pending.refresh)) return pending.promise;
    const promise = requestService(url && refresh ? url + "?refresh=true" : url, {}).then(
      async (response) => {
        const raw = response?.ok && (await readResponse(response));
        if (pending?.promise !== promise || owner !== scope()) return empty;
        pending = undefined;
        if (!isPlainObject(raw)) return publish(empty);
        const billing = billingSummary(raw.billing);
        return publish({
          billing,
          upgradeHandoffEnabled: paired && billing.available && raw.upgradeHandoffEnabled === true,
        });
      },
    );
    pending = { refresh, promise };
    return promise;
  }

  return {
    start() {
      started = true;
      if (owner) void read();
    },
    read,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
