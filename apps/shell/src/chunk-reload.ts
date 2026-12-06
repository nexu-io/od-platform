import { storageKey } from "@opendesignai/contracts";
import { browserStorage } from "./storage/persistence.ts";

/**
 * Only the shell reloads the page (B2 decision 9; contract §4). When a lazily loaded chunk
 * fails, after a deploy replaced it, Vite fires `vite:preloadError` on `window`; the shell
 * reloads once and keeps the error from surfacing. Within the cooldown it lets the error
 * through instead, so a chunk that is really gone cannot cause a reload loop: the product's
 * route then shows its notice. Products never reload and never listen for this event.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export const CHUNK_RELOAD_KEY = storageKey("shell", "chunk-reload");
/** @internal Exported for its tests; knip --production ignores it. */
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function installChunkReload(
  win: Pick<Window, "addEventListener" | "removeEventListener" | "sessionStorage"> & {
    location: Pick<Location, "reload">;
  } = window,
  now: () => number = Date.now,
): () => void {
  const onPreloadError = (event: Event) => {
    const last = Number(read(win, CHUNK_RELOAD_KEY) ?? 0);
    if (now() - last < CHUNK_RELOAD_COOLDOWN_MS) return;
    if (!write(win, CHUNK_RELOAD_KEY, String(now()))) return;
    event.preventDefault();
    win.location.reload();
  };
  win.addEventListener("vite:preloadError", onPreloadError);
  return () => win.removeEventListener("vite:preloadError", onPreloadError);
}

function read(win: Pick<Window, "sessionStorage">, key: string): string | null {
  try {
    return browserStorage("session", win).getItem(key);
  } catch {
    // fail-open: reloading still requires a successful cooldown write.
    return null;
  }
}

function write(win: Pick<Window, "sessionStorage">, key: string, value: string): boolean {
  try {
    browserStorage("session", win).setItem(key, value);
    return true;
  } catch {
    // fail-open: let the preload error surface when the reload guard cannot be saved.
    return false;
  }
}
