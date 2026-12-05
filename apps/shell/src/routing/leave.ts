/**
 * Leave guards (`chrome@1` `setLeaveGuard`), one per product. Before the shell leaves a
 * product it emits `leaveRequested`; the product flushes its work and clears its guard. If the
 * guard is still set after `LEAVE_GUARD_TIMEOUT_MS`, the shell asks the user, showing the
 * guard's message (contract §2, `chrome@1`).
 */
import { LEAVE_GUARD_TIMEOUT_MS, type LeaveGuard } from "@opendesignai/contracts";

/** @internal Exported for its tests; knip --production ignores it. */
export type LeaveReason = "navigate" | "unmount" | "close";

export interface LeaveGuards {
  set(product: string, guard: LeaveGuard | null): void;
  get(product: string): LeaveGuard | null;
  /**
   * Resolves true when the product may be left: it had no guard, cleared it in time, or the
   * user chose to leave anyway.
   */
  confirmLeave(product: string, reason: LeaveReason, notify: () => void): Promise<boolean>;
}

export function createLeaveGuards(
  ask: (message: string) => boolean,
  timeoutMs: number = LEAVE_GUARD_TIMEOUT_MS,
): LeaveGuards {
  const guards = new Map<string, LeaveGuard>();
  const waiting = new Map<string, Set<() => void>>();
  const cleared = (product: string) =>
    new Promise<boolean>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiting.get(product)?.delete(done);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiting.get(product)?.delete(done);
        resolve(false);
      }, timeoutMs);
      const set = waiting.get(product) ?? new Set();
      set.add(done);
      waiting.set(product, set);
    });
  return {
    set(product, guard) {
      if (guard) {
        guards.set(product, guard);
        return;
      }
      guards.delete(product);
      for (const done of waiting.get(product) ?? []) done();
    },
    get: (product) => guards.get(product) ?? null,
    async confirmLeave(product, _reason, notify) {
      // Every product hears that it is being left, guard or not, so it can flush.
      const wait = guards.has(product) ? cleared(product) : null;
      notify();
      if (!wait || (await wait)) return true;
      const guard = guards.get(product);
      return guard ? ask(guard.message) : true;
    },
  };
}
