import {
  hostErr,
  hostOk,
  isPlainObject,
  type HostInvokeResult,
  type SignInRequest,
} from "@opendesignai/contracts";
import type { ShellStorage } from "../storage/preference.ts";
import type { AccountSummary, sessionApi } from "./api.ts";
import { sessionStamp } from "./startup-session.ts";
import { intentGeneration } from "./sync.ts";

type Result = HostInvokeResult<{ started: boolean }>;
const failed = () => hostErr("VERIFICATION_FAILED", "Game sign-in could not be verified");
const interrupted = () => hostErr("ABORTED", "Game sign-in was interrupted");
const closed = () => hostErr("USER_DENIED", "Sign-in was cancelled");

export function createGamePopup(options: {
  api: ReturnType<typeof sessionApi>;
  storage: ShellStorage;
  eligible(): boolean;
  prepare(request: SignInRequest): URLSearchParams;
  commit(
    summary: AccountSummary,
    generation: string,
    request: SignInRequest,
    signal: AbortSignal,
  ): void;
}) {
  let active: AbortController | undefined;

  async function start(request: SignInRequest, caller?: AbortSignal): Promise<Result> {
    if (caller?.aborted) return interrupted();
    if (active || !options.eligible()) return hostErr("BUSY", "Game sign-in is not ready");
    const stamp = sessionStamp(options.storage);
    const generation = intentGeneration(options.storage)?.id;
    if (!stamp || !generation) return failed();
    const params = options.prepare(request);
    const id = crypto.randomUUID();
    params.set("popup", "1");
    params.set("popup_id", id);
    const url = options.api.loginUrl(params);
    if (!url) return hostErr("UNSUPPORTED", "Game sign-in is unavailable");
    const controller = new AbortController();
    active = controller;
    const signal = caller ? AbortSignal.any([controller.signal, caller]) : controller.signal;
    try {
      return await openPopup(url, id, signal, async () => {
        const summary = await options.api.summary(true, signal);
        if (signal.aborted || stamp !== sessionStamp(options.storage) || !options.eligible())
          return failed();
        if (summary.account.state !== "signed-in" || !summary.account.workspace) return failed();
        options.commit(summary, generation, request, signal);
        return hostOk({ started: true });
      });
    } finally {
      active = undefined;
      controller.abort();
    }
  }

  return { start, pending: () => !!active, cancel: () => active?.abort() };
}

async function openPopup(
  url: string,
  id: string,
  signal: AbortSignal,
  verify: () => Promise<Result>,
): Promise<Result> {
  const { promise, resolve } = Promise.withResolvers<Result>();
  const started = Date.now();
  const abort = () => resolve(interrupted());
  if (signal.aborted) return interrupted();
  let child: Window | null = null;
  let channel: BroadcastChannel | undefined;
  let checking = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  function receive(data: unknown) {
    if (
      checking ||
      signal.aborted ||
      !isPlainObject(data) ||
      data.type !== "om:auth-popup-result" ||
      data.attemptId !== id ||
      typeof data.ts !== "number" ||
      !Number.isFinite(data.ts) ||
      data.ts < started - 1000
    )
      return;
    if (data.status === "success") {
      checking = true;
      clearTimeout(grace);
      void verify().then(resolve, () => resolve(failed()));
    }
    if (data.status === "cancelled") resolve(closed());
    if (data.status === "error") resolve(failed());
  }
  function onStorage(event: StorageEvent) {
    if (event.key !== "om_auth_popup_signal_v1" || !event.newValue) return;
    try {
      receive(JSON.parse(event.newValue));
    } catch {
      // fail-open: Malformed peer data cannot complete a login.
      return;
    }
  }
  function onMessage(event: MessageEvent) {
    if (child && event.source === child && event.origin === location.origin) receive(event.data);
  }
  function onClose() {
    // An IdP COOP switch can sever the opener while the popup is still in use.
    if (checking || !child?.closed || grace || !document.hasFocus()) return;
    grace = setTimeout(() => resolve(closed()), 250);
  }
  signal.addEventListener("abort", abort, { once: true });
  window.addEventListener("pagehide", abort);
  window.addEventListener("message", onMessage);
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", onClose);
  try {
    channel = new BroadcastChannel("om_auth_popup_v1");
    channel.addEventListener("message", (event) => receive(event.data));
  } catch {
    channel = undefined;
  }
  const poll = setInterval(onClose, 400);
  const timer = setTimeout(() => resolve(hostErr("TIMEOUT", "Game sign-in timed out")), 300_000);
  try {
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - 520) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - 660) / 2));
    try {
      child = window.open(
        url,
        "om-auth-popup-" + id,
        `popup=yes,width=520,height=660,left=${left},top=${top},resizable=yes,scrollbars=yes`,
      );
    } catch {
      child = null;
    }
    if (!child || child.closed) return hostErr("POLICY_DENIED", "Sign-in popup was blocked");
    return await promise;
  } finally {
    clearInterval(poll);
    clearTimeout(grace);
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    window.removeEventListener("pagehide", abort);
    window.removeEventListener("message", onMessage);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", onClose);
    channel?.close();
    if (child && !child.closed) child.close();
  }
}
