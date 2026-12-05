import { afterEach, describe, expect, it, vi } from "vitest";
import { posthogQueue, type StudioEvent } from "./posthog.ts";

function event(id: number): StudioEvent {
  return {
    event: "session_start",
    event_id: String(id),
    occurred_at: new Date().toISOString(),
    entrypoint: "studio",
    device_timezone: "UTC",
    utc_offset_minutes: 0,
    properties: {},
  };
}

afterEach(() => vi.useRealTimers());

describe("PostHog queue", () => {
  it("keeps 64 events, rejects duplicate ids and shares one request between concurrent flushes", async () => {
    const first = Promise.withResolvers<"sent">();
    const send = vi.fn<Parameters<typeof posthogQueue>[0]>(async () => "sent");
    send.mockReturnValueOnce(first.promise);
    const queue = posthogQueue(send, () => true);
    for (let id = 0; id < 64; id += 1) expect(queue.enqueue(event(id), "device")).toBe("queued");
    expect(queue.enqueue(event(0), "device")).toBe("duplicate");
    expect(queue.enqueue(event(64), "device")).toBe("full");

    const pending = [queue.flush(), queue.flush()];
    expect(send).toHaveBeenCalledOnce();
    first.resolve("sent");
    await Promise.all(pending);
    expect(send.mock.calls.map(([batch]) => batch.length)).toEqual([16, 16, 16, 16]);
    expect(send.mock.calls.flatMap(([batch]) => batch.map(({ event_id }) => event_id))).toEqual(
      Array.from({ length: 64 }, (_, id) => String(id)),
    );
  });

  it("backs off after a retry and preserves the id of each retried event", async () => {
    vi.useFakeTimers();
    const send = vi.fn<Parameters<typeof posthogQueue>[0]>(async () => "retry");
    send.mockResolvedValueOnce("retry").mockResolvedValueOnce("sent");
    const queue = posthogQueue(send, () => true);
    const original = event(0);
    queue.enqueue(original, "device");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(send).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls.map(([batch]) => batch)).toEqual([[original], [original]]);
  });

  it("drops events older than a day", async () => {
    vi.useFakeTimers();
    const send = vi.fn<Parameters<typeof posthogQueue>[0]>(async () => "sent");
    const queue = posthogQueue(send, () => true);
    queue.enqueue(event(0), "device");
    vi.setSystemTime(Date.now() + 86_400_001);
    queue.enqueue(event(1), "device");
    await queue.flush();
    expect(send.mock.calls.map(([batch]) => batch.map(({ event_id }) => event_id))).toEqual([
      ["1"],
    ]);
  });
});
