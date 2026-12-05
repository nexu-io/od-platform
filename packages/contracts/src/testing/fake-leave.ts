import { hostErr, hostOk, type HostInvokeResult } from "../bridge.ts";
import { LEAVE_GUARD_TIMEOUT_MS, type ChromeV1, type LeaveGuard } from "../capabilities/chrome.ts";
import { isPlainObject } from "../json.ts";
import type { FakeHostState } from "./fake-capabilities.ts";

type LeaveRequested = ChromeV1["events"]["leaveRequested"];
let sequence = 0;

export function createFakeLeave(state: FakeHostState) {
  const waiting = new Map<string, (allowed: boolean) => void>();
  const guarded = () => state.leaveGuard !== null || (state.leaveGuards?.size ?? 0) > 0;
  return {
    set({ guard, id }: { guard: LeaveGuard | null; id?: string }): HostInvokeResult<null> {
      if (guard !== null && typeof guard?.message !== "string") {
        return hostErr("INVALID_PARAMS", "guard must be null or have a message");
      }
      if (id !== undefined && (typeof id !== "string" || id === "")) {
        return hostErr("INVALID_PARAMS", "id must be a non-empty string");
      }
      if (id === undefined) state.leaveGuard = guard;
      else if (guard === null) state.leaveGuards?.delete(id);
      else (state.leaveGuards ??= new Map()).set(id, guard);
      if (!guarded()) {
        for (const finish of waiting.values()) finish(true);
      }
      return hostOk(null);
    },
    confirm(params: unknown): HostInvokeResult<null> {
      const requestId = isPlainObject(params) ? params.requestId : undefined;
      if (typeof requestId !== "string" || requestId === "") {
        return hostErr("INVALID_PARAMS", "requestId must be a non-empty string");
      }
      const finish = waiting.get(requestId);
      if (!finish) return hostErr("CONFLICT", "the leave request is no longer pending");
      finish(true);
      return hostOk(null);
    },
    async request(
      notify: (payload: LeaveRequested) => void,
      reason: LeaveRequested["reason"],
      timeoutMs: number = LEAVE_GUARD_TIMEOUT_MS,
    ): Promise<boolean> {
      const requestId = String(++sequence);
      if (!guarded()) {
        notify({ reason, requestId });
        return true;
      }
      const wait = Promise.withResolvers<boolean>();
      const finish = (allowed: boolean) => {
        waiting.delete(requestId);
        clearTimeout(timer);
        wait.resolve(allowed);
      };
      const timer = setTimeout(() => finish(!guarded()), timeoutMs);
      waiting.set(requestId, finish);
      try {
        notify({ reason, requestId });
        return await wait.promise;
      } finally {
        finish(false);
      }
    },
  };
}
