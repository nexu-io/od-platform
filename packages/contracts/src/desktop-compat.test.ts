import { describe, expectTypeOf, it } from "vitest";
import type {
  HostCapabilityDescriptor,
  HostErrorCode,
  HostInvokeResult,
  UniversalHostBridge,
} from "./bridge.ts";
import type * as Desktop from "./desktop-contract.fixture.ts";

// Checked by `pnpm typecheck` (tsc includes test files): the shared bridge types stay
// compatible with the desktop host contract they were taken from.
//
// Known, intended differences (pending owner confirmation, docs/contract.md §1.3):
// - `info()` returns `HostInfo`, not the desktop `HostRuntimeInfo`, so the two bridge types
//   are not assignable to each other as a whole;
// - `capability` arguments are capability ids (`session@1`), where the desktop passes names;
// - `QUOTA_EXCEEDED` is an added error code, so an od-platform result is not a desktop result.
describe("compatibility with the desktop host contract", () => {
  it("accepts desktop results, error codes and capability descriptors", () => {
    expectTypeOf<Desktop.HostInvokeResult<{ n: number }>>().toExtend<
      HostInvokeResult<{ n: number }>
    >();
    expectTypeOf<Desktop.HostErrorCode>().toExtend<HostErrorCode>();
    expectTypeOf<Desktop.HostCapabilityDescriptor>().toEqualTypeOf<HostCapabilityDescriptor>();
  });

  it("keeps the desktop bridge methods apart from info()", () => {
    expectTypeOf<Omit<Desktop.UniversalHostBridge, "info">>().toExtend<
      Omit<UniversalHostBridge, "info">
    >();
    expectTypeOf<Parameters<UniversalHostBridge["subscribe"]>>().toEqualTypeOf<
      Parameters<Desktop.UniversalHostBridge["subscribe"]>
    >();
  });
});
