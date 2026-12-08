import { describe, expect, it, vi } from "vitest";
import { CHUNK_RELOAD_KEY, installChunkReload, type PreloadOutcome } from "./chunk-reload.ts";

function fakeWindow(storage: Pick<Storage, "getItem" | "setItem">) {
  const target = new EventTarget();
  return Object.assign(target, {
    sessionStorage: storage as Storage,
    location: { reload: vi.fn<() => void>() },
  });
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function preloadError(win: EventTarget): Event {
  const event = new Event("vite:preloadError", { cancelable: true });
  win.dispatchEvent(event);
  return event;
}

describe("installChunkReload", () => {
  it("reloads once per tab, then shows the failure and lets the error through", () => {
    const storage = memoryStorage();
    const win = fakeWindow(storage);
    const showFailure = vi.fn<() => void>();
    const report = vi.fn<(outcome: PreloadOutcome) => void>();
    installChunkReload(showFailure, win, report);

    expect(preloadError(win).defaultPrevented).toBe(true);
    expect(win.location.reload).toHaveBeenCalledOnce();
    expect(storage.values.get(CHUNK_RELOAD_KEY)).toBe("1");

    const reloaded = fakeWindow(storage);
    installChunkReload(showFailure, reloaded, report);
    expect(preloadError(reloaded).defaultPrevented).toBe(false);
    expect(reloaded.location.reload).not.toHaveBeenCalled();
    expect(showFailure).toHaveBeenCalledTimes(2);
    expect(report.mock.calls).toEqual([["reload"], ["abandoned"]]);
  });

  it("continues recovery when reporting throws", () => {
    const win = fakeWindow(memoryStorage());
    installChunkReload(vi.fn(), win, () => {
      throw new Error("reporting failed");
    });
    expect(preloadError(win).defaultPrevented).toBe(true);
    expect(win.location.reload).toHaveBeenCalledOnce();
  });

  it("never reloads when it cannot remember that it did", () => {
    const win = fakeWindow({
      getItem: () => null,
      setItem: () => {
        throw new Error("storage is disabled");
      },
    });
    installChunkReload(vi.fn(), win);
    expect(preloadError(win).defaultPrevented).toBe(false);
    expect(win.location.reload).not.toHaveBeenCalled();
  });

  it("lets the failure surface when it cannot read the guard", () => {
    const setItem = vi.fn<Storage["setItem"]>();
    const win = fakeWindow({
      getItem: () => {
        throw new Error("storage cannot be read");
      },
      setItem,
    });
    installChunkReload(vi.fn(), win);
    expect(preloadError(win).defaultPrevented).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(win.location.reload).not.toHaveBeenCalled();
  });

  it("stops listening when uninstalled", () => {
    const win = fakeWindow(memoryStorage());
    installChunkReload(vi.fn(), win)();
    preloadError(win);
    expect(win.location.reload).not.toHaveBeenCalled();
  });
});
