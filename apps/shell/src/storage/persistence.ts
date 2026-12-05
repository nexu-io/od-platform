import { storageKey, type LegacyStorageKey, type StorageArea } from "@opendesignai/contracts";
import { compileLegacyKeys } from "./legacy-rules.ts";

export type StorageBackend = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type BrowserStorage = Pick<Window, "localStorage" | "sessionStorage">;

export function browserStorage(
  area: StorageArea,
  browser: BrowserStorage = window,
): StorageBackend {
  return area === "local" ? browser.localStorage : browser.sessionStorage;
}

export interface PersistenceOptions {
  open?: (area: StorageArea) => StorageBackend;
  dualWrite?: boolean;
  legacyKeys?: ReadonlyMap<string, readonly LegacyStorageKey[]>;
}

export function createPersistence({
  open = browserStorage,
  dualWrite = true,
  legacyKeys = new Map(),
}: PersistenceOptions = {}) {
  const resolveLegacy = compileLegacyKeys(legacyKeys);
  const scoped = (owner: string, version?: number) => {
    const target = (key: string, area: StorageArea) => {
      const current = storageKey(owner, key, version);
      return {
        current,
        marker: storageKey("shell", `legacy-migrated.${current}`),
        legacy: resolveLegacy(owner, key, area),
        store: open(area),
      };
    };
    const write = (key: string, value: string | null, area: StorageArea) => {
      const { store, current, marker, legacy } = target(key, area);
      const changes: Change[] = [{ key: current, value }];
      if (legacy && value === null) changes.unshift({ key: marker, value: "1" });
      if (legacy && dualWrite) {
        const raw = store.getItem(legacy.key);
        changes.push({ key: legacy.key, value: legacy.merge(value, raw) });
      }
      commit(store, changes);
    };
    return {
      get(key: string, area: StorageArea = "local") {
        const { store, current, marker, legacy } = target(key, area);
        const value = store.getItem(current);
        if (value !== null || !legacy || store.getItem(marker) !== null) return value;
        const raw = store.getItem(legacy.key);
        const old = raw === null ? null : legacy.read(raw);
        if (old !== null) {
          commit(store, [
            { key: marker, value: "1" },
            { key: current, value: old },
          ]);
        }
        return old;
      },
      set: (key: string, value: string, area: StorageArea = "local") => write(key, value, area),
      remove: (key: string, area: StorageArea = "local") => write(key, null, area),
    };
  };
  return { shell: scoped("shell"), forProduct: scoped };
}

type Change = { key: string; value: string | null };

function apply(store: StorageBackend, { key, value }: Change) {
  if (value === null) store.removeItem(key);
  else store.setItem(key, value);
}

function commit(store: StorageBackend, changes: readonly Change[]) {
  const applied: Change[] = [];
  try {
    for (const change of changes) {
      const previous = store.getItem(change.key);
      if (previous === change.value) continue;
      apply(store, change);
      applied.push({ key: change.key, value: previous });
    }
  } catch (error) {
    for (const change of applied.toReversed()) apply(store, change);
    throw error;
  }
}
