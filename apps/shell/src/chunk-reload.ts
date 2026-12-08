import { storageKey } from "@opendesignai/contracts";
import { browserStorage } from "./storage/persistence.ts";

/** @internal Exported for its tests. */
export const CHUNK_RELOAD_KEY = storageKey("shell", "chunk-reload");

export type PreloadOutcome = "reload" | "abandoned";

export function installChunkReload(
  showFailure: () => void,
  win: Pick<Window, "addEventListener" | "removeEventListener" | "sessionStorage"> & {
    location: Pick<Location, "reload">;
  } = window,
  observe?: (outcome: PreloadOutcome) => void,
): () => void {
  const onPreloadError = (event: Event) => {
    showFailure();
    let reload = false;
    try {
      const storage = browserStorage("session", win);
      if (storage.getItem(CHUNK_RELOAD_KEY) === null) {
        storage.setItem(CHUNK_RELOAD_KEY, "1");
        reload = true;
      }
    } catch {
      // fail-open: let the preload error surface if the reload guard is unavailable.
    }
    try {
      observe?.(reload ? "reload" : "abandoned");
    } catch {
      // fail-open: reporting must never affect chunk recovery.
    }
    if (!reload) return;
    event.preventDefault();
    win.location.reload();
  };
  win.addEventListener("vite:preloadError", onPreloadError);
  return () => win.removeEventListener("vite:preloadError", onPreloadError);
}
