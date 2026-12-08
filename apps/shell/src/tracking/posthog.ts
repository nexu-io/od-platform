import type { Properties } from "./schema-validation.ts";

export interface StudioEvent {
  event: string;
  event_id: string;
  occurred_at: string;
  entrypoint: "studio";
  device_timezone: string | null;
  utc_offset_minutes: number;
  properties: Properties;
}

const maxAge = 86_400_000;
const flushBudget = 2_000;
const batchSize = 16;
const maxQueue = 64;
type Queued = { event: StudioEvent; device: string; at: number };
type SendResult = "sent" | "drop" | "retry";

export function posthogQueue(
  send: (
    events: readonly StudioEvent[],
    deviceId: string,
    signal: AbortSignal,
  ) => Promise<SendResult>,
  enabled: () => boolean,
) {
  let queue: Queued[] = [];
  const seen = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: { controller: AbortController; sent: Promise<SendResult> } | undefined;
  let failures = 0;

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function reset() {
    queue = [];
    seen.clear();
    failures = 0;
    clearTimer();
    active?.controller.abort();
  }

  function prune() {
    const oldest = Date.now() - maxAge;
    queue = queue.filter(({ at }) => at >= oldest);
  }

  function schedule() {
    if (timer || active || queue.length === 0) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        void sendOne();
      },
      Math.min(60_000, 1_000 * 2 ** failures),
    );
  }

  function sendOne(): Promise<SendResult> {
    if (!enabled()) {
      reset();
      return Promise.resolve("drop");
    }
    if (active) return active.sent;
    clearTimer();
    prune();
    const first = queue[0];
    if (!first) return Promise.resolve("sent");
    const candidates = queue.slice(0, batchSize);
    const boundary = candidates.findIndex(({ device }) => device !== first.device);
    const batch = boundary < 0 ? candidates : candidates.slice(0, boundary);
    const controller = new AbortController();
    const sent = send(
      batch.map(({ event }) => event),
      first.device,
      controller.signal,
    )
      .catch((): SendResult => (controller.signal.aborted ? "drop" : "retry"))
      .then((result) => {
        if (controller.signal.aborted) return "drop";
        failures = result === "retry" ? Math.min(6, failures + 1) : 0;
        if (result !== "retry") {
          const delivered = new Set(batch);
          queue = queue.filter((entry) => !delivered.has(entry));
        }
        return result;
      })
      .finally(() => {
        active = undefined;
        schedule();
      });
    active = { controller, sent };
    return sent;
  }

  return {
    enqueue(event: StudioEvent, device: string) {
      if (!enabled()) return "disabled";
      if (seen.has(event.event_id)) return "duplicate";
      prune();
      if (queue.length >= maxQueue) return "full";
      queue.push({ event, device, at: Date.now() });
      seen.add(event.event_id);
      if (seen.size > 2_048) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      schedule();
      return "queued";
    },
    async flush(signal?: AbortSignal) {
      const deadline = performance.now() + flushBudget;
      while (queue.length && performance.now() + 1_000 <= deadline) {
        if (signal?.aborted || (await sendOne()) === "retry") break;
      }
    },
    reset,
  };
}
