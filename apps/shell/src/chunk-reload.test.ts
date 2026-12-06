import { describe, expect, it, vi } from "vitest";
import { CHUNK_RELOAD_COOLDOWN_MS, CHUNK_RELOAD_KEY, installChunkReload } from "./chunk-reload.ts";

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
  it("reloads once for a missing chunk, then lets errors through during the cooldown", () => {
    let now = 1_000_000;
    const storage = memoryStorage();
    const win = fakeWindow(storage);
    installChunkReload(win, () => now);

    expect(preloadError(win).defaultPrevented).toBe(true);
    expect(win.location.reload).toHaveBeenCalledOnce();
    expect(storage.values.get(CHUNK_RELOAD_KEY)).toBe("1000000");

    now += CHUNK_RELOAD_COOLDOWN_MS - 1;
    expect(preloadError(win).defaultPrevented).toBe(false);
    expect(win.location.reload).toHaveBeenCalledOnce();

    now += 1;
    expect(preloadError(win).defaultPrevented).toBe(true);
    expect(win.location.reload).toHaveBeenCalledTimes(2);
  });

  it("never reloads when it cannot remember that it did", () => {
    const win = fakeWindow({
      getItem: () => null,
      setItem: () => {
        throw new Error("storage is disabled");
      },
    });
    installChunkReload(win);
    expect(preloadError(win).defaultPrevented).toBe(false);
    expect(win.location.reload).not.toHaveBeenCalled();
  });

  it("can reload after a failed cooldown read if it can still write the guard", () => {
    const setItem = vi.fn<Storage["setItem"]>();
    const win = fakeWindow({
      getItem: () => {
        throw new Error("storage cannot be read");
      },
      setItem,
    });
    installChunkReload(win, () => 1_000_000);
    expect(preloadError(win).defaultPrevented).toBe(true);
    expect(setItem).toHaveBeenCalledExactlyOnceWith(CHUNK_RELOAD_KEY, "1000000");
    expect(win.location.reload).toHaveBeenCalledOnce();
  });

  it("stops listening when uninstalled", () => {
    const win = fakeWindow(memoryStorage());
    installChunkReload(win)();
    preloadError(win);
    expect(win.location.reload).not.toHaveBeenCalled();
  });
});
