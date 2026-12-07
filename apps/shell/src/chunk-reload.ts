import { storageKey } from "@opendesignai/contracts";
import { browserStorage } from "./storage/persistence.ts";

/** @internal Exported for its tests. */
export const CHUNK_RELOAD_KEY = storageKey("shell", "chunk-reload");

export function installChunkReload(
  showFailure: () => void,
  win: Pick<Window, "addEventListener" | "removeEventListener" | "sessionStorage"> & {
    location: Pick<Location, "reload">;
  } = window,
): () => void {
  const onPreloadError = (event: Event) => {
    showFailure();
    try {
      const storage = browserStorage("session", win);
      if (storage.getItem(CHUNK_RELOAD_KEY) !== null) return;
      storage.setItem(CHUNK_RELOAD_KEY, "1");
    } catch {
      // fail-open: let the preload error surface if the reload guard is unavailable.
      return;
    }
    event.preventDefault();
    win.location.reload();
  };
  win.addEventListener("vite:preloadError", onPreloadError);
  return () => win.removeEventListener("vite:preloadError", onPreloadError);
}
