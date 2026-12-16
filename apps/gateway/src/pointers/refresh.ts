import { leasedSnapshot } from "../leased-snapshot.ts";
import type { CurrentPointerReader } from "./dynamo.ts";
import type { CurrentPointer } from "./model.ts";

export const unavailablePointer = { mismatch: true, unavailable: true } as const;

export function refreshingPointer<T>(
  read: CurrentPointerReader,
  validate: (pointer: CurrentPointer) => Promise<T>,
  clock?: () => number,
  loadTimeoutMs?: number,
) {
  return leasedSnapshot(read, (pointer) => pointer.generation, validate, {
    name: "DynamoDB pointer",
    ...(clock && { clock }),
    ...(loadTimeoutMs && { loadTimeoutMs }),
    retainOnReadFailure: true,
  });
}
