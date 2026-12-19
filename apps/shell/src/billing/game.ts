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

function studioReturnPage() {
  const query = new URLSearchParams(location.search);
  const safe = new URLSearchParams();
  const navigation = [
    "game",
    "id",
    "project",
    "task",
    "chat",
    "model",
    "template",
    "view",
    "section",
    "tab",
    "scene",
    "skill",
    "mode",
  ];
  for (const key of navigation) {
    const values = query.getAll(key);
    const [value] = values;
    if (
      values.length === 1 &&
      value &&
      /^[a-zA-Z0-9_.-]+$/u.test(value) &&
      value !== "." &&
      value !== ".."
    )
      safe.set(key, value);
  }
  const page = location.pathname + (safe.size ? "?" + safe.toString() : "");
  return page.length <= 512 ? page : location.pathname;
}

export function bindGamePricing(
  href: string | undefined,
  handoff: string | undefined,
  initial: AccountSummary,
  current: AccountSummary,
) {
  if (!href || !handoff || initial.account.state !== current.account.state) return;
  const url = new URL(href, location.origin);
  if (url.origin !== location.origin || url.pathname !== handoff) return;
  const params = url.searchParams;
  if (initial.account.state === "signed-in") {
    const { appUserId, externalWorkspaceId } = initial;
    if (
      !appUserId?.trim() ||
      !externalWorkspaceId?.trim() ||
      current.appUserId !== appUserId ||
      current.externalWorkspaceId !== externalWorkspaceId ||
      params.get("requireAuth") !== "1" ||
      params.get("expectedAppUserId") !== appUserId
    )
      return;
    params.set("expectedExternalWorkspaceId", externalWorkspaceId);
  } else if (initial.account.state !== "signed-out" || params.has("requireAuth")) return;
  params.set("studioReturnPage", studioReturnPage());
  return url.href;
}

export function createGameBilling(
  session: ReturnType<typeof createSession>,
  service: string | undefined,
  paired: boolean | undefined,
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
    const upgradeHandoffEnabled =
      paired !== false && billing.available && raw.upgradeHandoffEnabled === true;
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
    standalone: paired === false,
    guestPricing() {
      const { account, busy, loading } = session.snapshot();
      return (
        paired === true &&
        !busy &&
        !loading &&
        account.state === "signed-out" &&
        Boolean(session.billingHandoff(true))
      );
    },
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
