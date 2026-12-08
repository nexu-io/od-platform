import { afterEach, expect, it, vi } from "vitest";
import { record } from "../diagnostics.ts";
import type { Shell } from "../shell.ts";
import { installRum } from "./rum.ts";

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const values = new Map<string, string>();
  const storage = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => values.set(key, value),
    remove: (key: string) => values.delete(key),
  };
  const count = vi.fn<(...args: unknown[]) => void>();
  const flush = vi.fn<() => Promise<boolean>>(async () => true);
  const sentry = Promise.resolve({ metrics: { count, distribution: vi.fn<() => void>() }, flush });
  const shell = {
    storage,
    sessions: { mounted: () => "alpha" },
    guards: { get: () => ({ message: "private draft" }) },
    history: { subscribe: () => () => undefined },
    telemetry: { navigationSampleRate: 0 },
    tracking: { allowed: () => true },
  } as unknown as Shell;
  vi.stubGlobal("location", { pathname: "/alpha/editor" });
  vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }], now: () => 1 });
  const browser = new EventTarget();
  vi.stubGlobal("window", browser);
  return { shell, sentry, count, flush, browser };
}

it("starts delivery before reload even if a replacement document never starts", async () => {
  const { shell, sentry, count, flush } = fixture();
  const preload = installRum(shell, sentry).preloadError;
  await sentry;
  preload("reload");
  expect(count).toHaveBeenCalledExactlyOnceWith("od.shell.preload_error", 1, {
    attributes: { outcome: "reload", unsaved: true, first_in_session: true },
  });
  expect(flush).toHaveBeenCalledOnce();
});

it("delivers a queued reload count when the SDK becomes ready before pagehide", async () => {
  const { shell, sentry, count, browser } = fixture();
  const ready = Promise.withResolvers<Awaited<typeof sentry>>();
  installRum(shell, ready.promise).preloadError("reload");
  expect(count).not.toHaveBeenCalled();
  ready.resolve(await sentry);
  await ready.promise;
  browser.dispatchEvent(new Event("pagehide"));
  expect(count).toHaveBeenCalledOnce();
  installRum(shell, sentry);
  await sentry;
  record({ type: "mount-failed", product: "alpha", detail: "private error" });
  expect(count).toHaveBeenCalledOnce();
});

it("does not count a different product mount after the retried mount fails", async () => {
  const { shell, sentry, count } = fixture();
  const preload = installRum(shell, sentry).preloadError;
  await sentry;
  preload("reload");
  installRum(shell, sentry);
  await sentry;
  record({ type: "mount-failed", product: "alpha", detail: "private error" });
  record({ type: "mounted", product: "beta" });
  expect(count).toHaveBeenCalledOnce();
});
