import { afterEach, expect, it, vi } from "vitest";
import { leasedSnapshot } from "./leased-snapshot.ts";

afterEach(() => vi.useRealTimers());

type Source = { generation: number; value: string };
const first = { generation: 1, value: "one" };
const second = { generation: 2, value: "two" };

function fixture(
  read: () => Promise<Source | undefined>,
  validate = (source: Source) => Promise.resolve(source.value),
) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  return leasedSnapshot(read, (source) => source.generation, validate, { name: "fixture" });
}

it("bounds cold start and discards a late completion before permitting a fresh attempt", async () => {
  const stalled = Promise.withResolvers<Source>();
  const read = vi
    .fn<() => Promise<Source>>()
    .mockReturnValueOnce(stalled.promise)
    .mockResolvedValue(second);
  const snapshot = fixture(read);
  const cold = snapshot.get();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await cold).toEqual({ status: "unavailable" });
  stalled.resolve(first);
  await vi.advanceTimersByTimeAsync(0);
  expect(snapshot.peek()).toEqual({ status: "unavailable" });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await snapshot.get()).toEqual({ status: "ready", value: "two" });
});

it("pauses idle work and coalesces concurrent cold wakeup requests onto the fresh lease", async () => {
  const read = vi.fn<() => Promise<Source>>().mockResolvedValue(first);
  const snapshot = fixture(read);
  expect(await snapshot.get()).toEqual({ status: "ready", value: "one" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(read).toHaveBeenCalledTimes(3);
  const waking = Promise.withResolvers<Source>();
  read.mockReturnValue(waking.promise);
  const requests = Promise.all([snapshot.get(), snapshot.get(), snapshot.get()]);
  expect(read).toHaveBeenCalledTimes(4);
  waking.resolve(second);
  expect(await requests).toEqual(
    Array.from({ length: 3 }, () => ({ status: "ready", value: "two" })),
  );
  expect(read).toHaveBeenCalledTimes(4);
});

it("revokes the old snapshot as soon as it observes a newer generation and rejects its regression after validation failure", async () => {
  const pending = Promise.withResolvers<string>();
  const read = vi
    .fn<() => Promise<Source>>()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockResolvedValue(first);
  const snapshot = fixture(read, (source) =>
    source.generation === 1 ? Promise.resolve(source.value) : pending.promise,
  );
  expect(await snapshot.get()).toEqual({ status: "ready", value: "one" });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await snapshot.get()).toEqual({ status: "unavailable" });
  pending.reject(new Error("invalid graph"));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await snapshot.get()).toEqual({ status: "unavailable" });
});
