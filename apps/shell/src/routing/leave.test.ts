import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEAVE_GUARD_TIMEOUT_MS } from "@opendesignai/contracts";
import { createLeaveGuards, type LeaveReason } from "./leave.ts";

const REASON: LeaveReason = "navigate";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createLeaveGuards", () => {
  it("lets an unguarded product go at once, after telling it", async () => {
    const ask = vi.fn<(message: string) => boolean>(() => false);
    const notify = vi.fn<() => void>();
    const guards = createLeaveGuards(ask);
    await expect(guards.confirmLeave("alpha", REASON, notify)).resolves.toBe(true);
    expect(notify).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
  });

  it("lets a product go that clears its guard when told", async () => {
    const ask = vi.fn<(message: string) => boolean>(() => false);
    const guards = createLeaveGuards(ask);
    guards.set("alpha", { message: "Unsaved draft" });
    const left = guards.confirmLeave("alpha", REASON, () => guards.set("alpha", null));
    await expect(left).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("waits up to the contract's timeout for the guard to clear", async () => {
    const guards = createLeaveGuards(() => false);
    guards.set("alpha", { message: "Saving" });
    const left = guards.confirmLeave("alpha", REASON, () => {});
    await vi.advanceTimersByTimeAsync(LEAVE_GUARD_TIMEOUT_MS - 1);
    guards.set("alpha", null);
    await expect(left).resolves.toBe(true);
  });

  it("asks the user with the guard's message once the timeout passes", async () => {
    const ask = vi.fn<(message: string) => boolean>(() => true);
    const guards = createLeaveGuards(ask, 100);
    guards.set("alpha", { message: "Discard the draft?" });
    const left = guards.confirmLeave("alpha", REASON, () => {});
    await vi.advanceTimersByTimeAsync(100);
    await expect(left).resolves.toBe(true);
    expect(ask).toHaveBeenCalledWith("Discard the draft?");

    ask.mockReturnValue(false);
    const stay = guards.confirmLeave("alpha", REASON, () => {});
    await vi.advanceTimersByTimeAsync(100);
    await expect(stay).resolves.toBe(false);
    expect(guards.get("alpha")).toEqual({ message: "Discard the draft?" });
  });

  it("keeps each product's guard to itself", async () => {
    const guards = createLeaveGuards(() => false, 100);
    guards.set("alpha", { message: "alpha" });
    expect(guards.get("beta")).toBeNull();
    const left = guards.confirmLeave("beta", REASON, () => {});
    await expect(left).resolves.toBe(true);
  });
});
