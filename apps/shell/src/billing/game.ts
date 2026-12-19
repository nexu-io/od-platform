import { isPlainObject, type BillingSummary } from "@opendesignai/contracts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";
import type { AccountSummary } from "../session/api.ts";
import type { createSession } from "../session/session.ts";
import { billingSummary } from "./summary.ts";

type State = {
  billing: BillingSummary;
  upgradeHandoffEnabled: boolean;
  popupBlocked?: boolean;
};

type ReadMode = "normal" | "background" | "refresh";
const backgroundInterval = 60_000;

function empty(): State {
  return { billing: { available: false }, upgradeHandoffEnabled: false };
}

export function bindGamePricing(
  href: string | undefined,
  handoff: string | undefined,
  initial: AccountSummary,
  current: AccountSummary,
) {
  const { appUserId, externalWorkspaceId } = initial;
  if (
    !href ||
    !handoff ||
    !appUserId?.trim() ||
    !externalWorkspaceId?.trim() ||
    current.appUserId !== appUserId ||
    current.externalWorkspaceId !== externalWorkspaceId
  )
    return;
  const url = new URL(href, location.origin);
  if (
    url.origin !== location.origin ||
    url.pathname !== handoff ||
    url.searchParams.get("requireAuth") !== "1" ||
    url.searchParams.get("expectedAppUserId") !== appUserId
  )
    return;
  url.searchParams.set("expectedExternalWorkspaceId", externalWorkspaceId);
  url.searchParams.set("studioReturnPage", location.pathname);
  return url.href;
}

export function createGameBilling(
  session: ReturnType<typeof createSession>,
  service: string | undefined,
  paired: boolean,
) {
  const url = serviceEndpoint(service, "account/billing");
  const listeners = new Set<() => void>();
  let state = empty();
  let lastRead = -Infinity;
  let started = false;
  let pending:
    | {
        refresh: boolean;
        controller: AbortController;
        result: ReturnType<typeof Promise.withResolvers<State>>;
      }
    | undefined;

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
    pending?.controller.abort();
    pending?.result.resolve(empty());
    pending = undefined;
    publish(empty());
    // The document transport must observe this session change before it can pin the request.
    if (started && owner) queueMicrotask(() => void read());
  });

  async function load(mode: ReadMode, signal: AbortSignal) {
    const response = await requestService(url && mode === "refresh" ? url + "?refresh=true" : url, {
      signal,
    });
    const raw = response?.ok && (await readResponse(response));
    if (signal.aborted || owner !== scope()) return empty();
    pending = undefined;
    if (mode === "background" && (!response || response.status >= 500)) return state;
    if (!isPlainObject(raw)) return publish(empty());
    const billing = billingSummary(raw.billing);
    const upgradeHandoffEnabled = paired && billing.available && raw.upgradeHandoffEnabled === true;
    return publish({
      billing,
      upgradeHandoffEnabled,
      ...(upgradeHandoffEnabled && state.popupBlocked && { popupBlocked: true }),
    });
  }

  function read(mode: ReadMode = "normal"): Promise<State> {
    const refresh = mode === "refresh";
    if (!owner || owner !== scope()) return Promise.resolve(empty());
    if (pending && (!refresh || pending.refresh)) return pending.result.promise;
    const controller = new AbortController();
    const result = Promise.withResolvers<State>();
    pending?.result.resolve(result.promise);
    pending?.controller.abort();
    pending = { refresh, controller, result };
    lastRead = performance.now();
    void load(mode, controller.signal).then(result.resolve, result.reject);
    return result.promise;
  }

  return {
    start() {
      started = true;
      if (owner) void read();
    },
    setPopupBlocked(popupBlocked: boolean) {
      if (Boolean(state.popupBlocked) !== popupBlocked) publish({ ...state, popupBlocked });
    },
    revalidate() {
      if (!pending && performance.now() - lastRead >= backgroundInterval) void read("background");
    },
    read: (refresh?: boolean) => read(refresh ? "refresh" : "normal"),
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
