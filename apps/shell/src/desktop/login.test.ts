import { expect, it, vi } from "vitest";
import { desktopLogin } from "./login.ts";
import type { DesktopHost } from "./host.ts";

it("does not recreate a login timer or publish state from an in-flight read after disposal", async () => {
  vi.useFakeTimers();
  try {
    const result = Promise.withResolvers<unknown>();
    const host: DesktopHost = {
      hasMethod: () => true,
      invoke: () => result.promise,
      subscribe: () => () => {},
    };
    const pending = vi.fn<() => void>();
    const authenticated = vi.fn<() => Promise<void>>(async () => {});
    const canceled = vi.fn<(failed: boolean) => void>();
    const login = desktopLogin(host, { pending, authenticated, canceled })!;
    const start = login.start();
    login.dispose();
    result.resolve({ status: "pending" });
    await start;
    expect(pending).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
