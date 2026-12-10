import { isDeepStrictEqual } from "node:util";
import type { CurrentPointerReader } from "./dynamo.ts";
import type { CurrentPointer } from "./model.ts";

const refreshMs = 2_000;
const mismatch = { mismatch: true, unavailable: true } as const;

export function refreshingPointer<T>(
  read: CurrentPointerReader,
  validate: (pointer: CurrentPointer) => Promise<T>,
  clock = () => performance.now(),
  maxAge = Infinity,
) {
  let observed: CurrentPointer | undefined;
  let lastSafe: { value: T; readAt: number } | undefined;
  let nextRefresh = -Infinity;
  let inFlight: Promise<T | typeof mismatch> | undefined;

  const safe = () => (lastSafe && clock() < lastSafe.readAt + maxAge ? lastSafe.value : mismatch);

  async function refresh() {
    const readAt = clock();
    let pointer: CurrentPointer;
    try {
      pointer = await read();
    } catch {
      console.warn("od-platform gateway: DynamoDB pointer read failed");
      return safe();
    }
    if (
      observed &&
      (pointer.generation < observed.generation ||
        (pointer.generation === observed.generation && !isDeepStrictEqual(pointer, observed)))
    ) {
      console.warn("od-platform gateway: DynamoDB pointer regression rejected");
      return safe();
    }
    observed = pointer;
    try {
      const value = await validate(pointer);
      lastSafe = { value, readAt };
      return safe();
    } catch {
      // A confirmed newer pointer may revoke the previous graph, especially on kill.
      lastSafe = undefined;
      console.warn("od-platform gateway: DynamoDB pointer selected graph unavailable");
      return mismatch;
    }
  }

  return () => {
    if (inFlight) return inFlight;
    if (clock() < nextRefresh) return Promise.resolve(safe());
    inFlight = refresh().finally(() => {
      nextRefresh = clock() + refreshMs;
      inFlight = undefined;
    });
    return inFlight;
  };
}
