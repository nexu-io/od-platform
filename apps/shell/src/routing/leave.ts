import { LEAVE_GUARD_TIMEOUT_MS, type LeaveGuard } from "@opendesignai/contracts";

/** @internal Exported for its tests; knip --production ignores it. */
export type LeaveReason = "navigate" | "unmount" | "close";

export interface LeaveGuards {
  set(product: string, guard: LeaveGuard | null, id?: string): void;
  clear(product: string): void;
  get(product: string): LeaveGuard | null;
  confirm(product: string, requestId: string): boolean;
  confirmLeave(
    product: string,
    reason: LeaveReason,
    notify: (requestId: string, reason: LeaveReason) => void,
  ): Promise<boolean>;
  confirmClose(product: string, notify: (requestId: string) => void): boolean;
}

type PendingLeave = { product: string; finish(allowed: boolean): void };

export function createLeaveGuards(
  ask: (message: string) => boolean | Promise<boolean>,
  timeoutMs: number = LEAVE_GUARD_TIMEOUT_MS,
): LeaveGuards {
  const guards = new Map<string, Map<string | undefined, LeaveGuard>>();
  const waiting = new Map<string, PendingLeave>();
  let sequence = 0;
  const get = (product: string) => guards.get(product)?.values().next().value ?? null;
  const clear = (product: string) => {
    guards.delete(product);
    for (const request of waiting.values()) {
      if (request.product === product) request.finish(true);
    }
  };
  return {
    set(product, guard, id) {
      if (guard) {
        const slots = guards.get(product) ?? new Map();
        slots.set(id, guard);
        guards.set(product, slots);
        return;
      }
      const slots = guards.get(product);
      slots?.delete(id);
      if (slots?.size === 0) clear(product);
    },
    clear,
    get,
    confirm(product, requestId) {
      const request = waiting.get(requestId);
      if (request?.product !== product) return false;
      request.finish(true);
      return true;
    },
    async confirmLeave(product, reason, notify) {
      const requestId = String(++sequence);
      if (!get(product)) {
        notify(requestId, reason);
        return true;
      }
      const wait = Promise.withResolvers<boolean>();
      const finish = (allowed: boolean) => {
        waiting.delete(requestId);
        clearTimeout(timer);
        wait.resolve(allowed);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      waiting.set(requestId, { product, finish });
      try {
        notify(requestId, reason);
        if (await wait.promise) return true;
        const guard = get(product);
        return guard ? ask(guard.message) : true;
      } finally {
        finish(false);
      }
    },
    confirmClose(product, notify) {
      const requestId = String(++sequence);
      let allowed = false;
      waiting.set(requestId, {
        product,
        finish(confirmed) {
          waiting.delete(requestId);
          allowed = confirmed;
        },
      });
      try {
        notify(requestId);
        return allowed || !get(product);
      } finally {
        waiting.delete(requestId);
      }
    },
  };
}
