import {
  LEAVE_GUARD_TIMEOUT_MS,
  type ChromeV1,
  type HostInvokeResult,
  type UniversalHostBridge,
} from "@opendesignai/contracts";
import { confirmLeave, type ShellSdk } from "../index.ts";
import { invokeLeaveConfirmation } from "../invoke.ts";
import type { CoreClients } from "./core-clients.ts";

type LeaveRequest = ChromeV1["events"]["leaveRequested"];
type OnLeave = (request: LeaveRequest) => void | Promise<void>;

export interface LeaveGuards {
  setSdk(sdk: ShellSdk | null): void;
  register(id: string, message: string, onLeave: OnLeave): () => void;
  confirm(requestId: string): Promise<HostInvokeResult<null>>;
}

export function createLeaveGuards(
  chrome: CoreClients["chrome"],
  bridge: UniversalHostBridge,
  aggregateId: string,
): LeaveGuards {
  const guards = new Map<string, { onLeave: OnLeave }>();
  const removed = new Set<string>();
  const aggregate = new Map<string, string>();
  let aggregateMessage: string | null = null;
  let slots = false;
  let connectedSdk: ShellSdk | null = null;
  let unsubscribe: (() => void) | undefined;
  let requests = 0;

  const write = (id: string, message: string | null): void => {
    void chrome.setLeaveGuard({ id, guard: message === null ? null : { message } });
  };

  const set = (id: string, message: string | null): void => {
    if (slots) {
      write(id, message);
      return;
    }
    if (message === null) aggregate.delete(id);
    else aggregate.set(id, message);
    const next = aggregate.values().next().value ?? null;
    if (next === aggregateMessage) return;
    aggregateMessage = next;
    write(aggregateId, next);
  };

  const clear = (id: string): void => set(id, null);

  // Browser close can require synchronous confirmation before the capability list arrives.
  const confirm: LeaveGuards["confirm"] = (requestId) =>
    connectedSdk
      ? confirmLeave(connectedSdk, requestId)
      : invokeLeaveConfirmation(bridge, requestId);

  async function leave(request: LeaveRequest): Promise<void> {
    const current = [...guards];
    requests += 1;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      requests -= 1;
      if (requests === 0) {
        for (const id of removed) clear(id);
        removed.clear();
      }
    };
    const timeout = setTimeout(finish, LEAVE_GUARD_TIMEOUT_MS);
    try {
      let failed = false;
      const saves: Promise<void>[] = [];
      for (const [, { onLeave }] of current) {
        try {
          const save = onLeave(request);
          if (save) saves.push(save);
        } catch {
          failed = true;
        }
      }
      // The shell checks close synchronously during beforeunload.
      if (saves.length > 0) {
        const results = await Promise.allSettled(saves);
        failed ||= results.some(({ status }) => status === "rejected");
      }
      if (failed || finished) return;
      if (request.requestId !== undefined) {
        const result = await confirm(request.requestId);
        if (result.ok || result.error.code !== "UNSUPPORTED" || finished) return;
      }
      for (const [id, guard] of current) {
        if (guards.get(id) === guard) clear(id);
      }
    } finally {
      finish();
    }
  }

  return {
    setSdk(sdk) {
      connectedSdk = sdk;
      if (slots || sdk?.chrome.confirmLeave === undefined) return;
      slots = true;
      // Until the C0 method is advertised, use one slot so older shells can keep all guards.
      for (const [id, message] of aggregate) write(id, message);
      if (aggregateMessage !== null) write(aggregateId, null);
      aggregate.clear();
    },
    register(id, message, onLeave) {
      guards.set(id, { onLeave });
      removed.delete(id);
      unsubscribe ??= chrome.on("leaveRequested", (request) => void leave(request));
      set(id, message);
      return () => {
        guards.delete(id);
        // Clearing the last slot would let the shell leave while a save is pending.
        if (requests > 0) removed.add(id);
        else clear(id);
        if (guards.size === 0) {
          unsubscribe?.();
          unsubscribe = undefined;
        }
      };
    },
    confirm,
  };
}
