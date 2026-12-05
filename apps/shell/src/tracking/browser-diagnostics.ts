import type { trackingApi, DiagnosticEvent } from "./api.ts";

export function browserDiagnostics(api: ReturnType<typeof trackingApi>, allowed: () => boolean) {
  let pending: DiagnosticEvent[] = [];
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;

  function discard() {
    pending = [];
    clearTimeout(timeout);
    timeout = undefined;
    active?.abort();
  }

  function schedule() {
    if (pending.length && timeout === undefined && !active) {
      timeout = setTimeout(() => void flush(), 5_000);
    }
  }

  async function flush() {
    clearTimeout(timeout);
    timeout = undefined;
    if (!allowed()) discard();
    if (!api.configured || !pending.length || active) return;
    const request = new AbortController();
    active = request;
    try {
      await api.sendDiagnostics(pending.splice(0, 20), request.signal);
    } catch {
      // fail-open: diagnostics must never report their own delivery failures.
    } finally {
      active = undefined;
      schedule();
    }
  }

  return {
    record(kind: string, message: string) {
      if (!api.configured || !allowed()) return;
      if (pending.length === 60) pending.shift();
      pending.push({ kind, message, stack: "", time: new Date().toISOString() });
      schedule();
    },
    flush,
    discard,
  };
}
