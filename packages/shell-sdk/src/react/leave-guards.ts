import {
  hostErr,
  hostOk,
  LEAVE_GUARD_TIMEOUT_MS,
  type ChromeV1,
  type HostInvokeResult,
  type UniversalHostBridge,
} from "@opendesignai/contracts";
import { invoke } from "../invoke.ts";
import type { CoreClients } from "./core-clients.ts";

type LeaveRequest = ChromeV1["events"]["leaveRequested"];
type OnLeave = (request: LeaveRequest) => void | Promise<void>;

export interface LeaveGuards {
  register(id: string, message: string, onLeave: OnLeave): () => void;
  confirm(requestId: string): Promise<HostInvokeResult<null>>;
}

export function createLeaveGuards(
  chrome: CoreClients["chrome"],
  bridge: UniversalHostBridge,
): LeaveGuards {
  const guards = new Map<string, { onLeave: OnLeave }>();
  const removed = new Set<string>();
  let unsubscribe: (() => void) | undefined;
  let requests = 0;

  const clear = (id: string): void => {
    void chrome.setLeaveGuard({ id, guard: null });
  };

  const confirm: LeaveGuards["confirm"] = async (requestId) => {
    const result = await invoke(bridge, "chrome@1", "confirmLeave", { requestId });
    if (!result.ok) return result;
    return result.data === null
      ? hostOk(null)
      : hostErr("INTERNAL_ERROR", "chrome@1 confirmLeave returned non-null data");
  };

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
    register(id, message, onLeave) {
      guards.set(id, { onLeave });
      removed.delete(id);
      unsubscribe ??= chrome.on("leaveRequested", (request) => void leave(request));
      void chrome.setLeaveGuard({ id, guard: { message } });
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
