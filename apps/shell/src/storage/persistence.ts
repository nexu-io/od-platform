import { storageKey, type LegacyStorageKey, type StorageArea } from "@opendesignai/contracts";
import { isShellLocale } from "../../../../registry/shell-locales.ts";
import { LEGACY_THEME_KEY, MOTION_LOCALE_KEY } from "./legacy-preferences.ts";
import { compileLegacyKeys } from "./legacy-rules.ts";

export type StorageBackend = Pick<Storage, "getItem" | "setItem" | "removeItem"> &
  Partial<Pick<Storage, "length" | "key">>;

export function browserStorage<Area extends StorageArea>(
  area: Area,
  browser: Pick<Window, `${Area}Storage`> = window,
): Storage {
  const key: `${Area}Storage` = `${area}Storage`;
  return browser[key];
}

export interface PersistenceOptions {
  open?: (area: StorageArea) => StorageBackend;
  dualWrite?: boolean;
  sharedLocale?: boolean;
  legacyKeys?: ReadonlyMap<string, readonly LegacyStorageKey[]>;
}

export function createPersistence({
  open = browserStorage,
  dualWrite = true,
  sharedLocale = false,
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
    const write = (
      key: string,
      value: string | null,
      area: StorageArea,
      signal?: AbortSignal,
      companion?: Change,
    ) => {
      const { store, current, marker, legacy } = target(key, area);
      const changes: PendingChange[] = [{ key: current, value }];
      if (legacy && !legacy.readOnly && dualWrite) {
        changes.push({ key: legacy.key, value: (previous) => legacy.merge(value, previous) });
      }
      if (companion) changes.push(companion);
      if (legacy && value === null) changes.push({ key: marker, value: "1" });
      if (
        dualWrite &&
        area === "local" &&
        legacy?.key === LEGACY_THEME_KEY &&
        open === browserStorage
      ) {
        const locks = window.navigator.locks;
        if (locks) {
          return locks.request(`od:storage:${legacy.key}`, signal ? { signal } : {}, () => {
            commit(store, changes);
          });
        }
      }
      commit(store, changes);
    };
    return {
      get(key: string, area: StorageArea = "local", migrate = true) {
        const { store, current, marker, legacy } = target(key, area);
        const value = store.getItem(current);
        if (sharedLocale && dualWrite && owner === "shell" && legacy?.key === MOTION_LOCALE_KEY) {
          const locale = store.getItem(legacy.key);
          if (!isShellLocale(locale)) return value;
          if (migrate && value !== locale) {
            try {
              commit(store, [
                { key: marker, value: "1" },
                { key: current, value: locale },
              ]);
            } catch {
              // fail-open: Motion's saved choice is usable even if the shell copy exceeds quota.
            }
          }
          return locale;
        }
        if (value !== null || !legacy || store.getItem(marker) !== null) return value;
        const raw = store.getItem(legacy.key);
        const old = raw === null ? null : legacy.read(raw);
        if (old !== null && migrate) {
          commit(store, [
            { key: marker, value: "1" },
            { key: current, value: old },
          ]);
        }
        return old;
      },
      setOwned(key: string, value: string, ownerKey: string, id: string) {
        return write(key, value, "local", undefined, {
          key: storageKey(owner, ownerKey, version),
          value: id,
        });
      },
      set: (key: string, value: string, area: StorageArea = "local", signal?: AbortSignal) =>
        write(key, value, area, signal),
      remove: (key: string, area: StorageArea = "local", signal?: AbortSignal) =>
        write(key, null, area, signal),
      discard(key: string, area: StorageArea) {
        const { store, current, legacy } = target(key, area);
        store.removeItem(current);
        if (legacy && !legacy.readOnly) {
          const raw = store.getItem(legacy.key);
          if (raw !== null) apply(store, { key: legacy.key, value: legacy.merge(null, raw) });
        }
      },
    };
  };
  return {
    shell: {
      ...scoped("shell"),
      localCopies(key: string) {
        const store = open("local");
        const mapped = resolveLegacy("shell", key, "local");
        const raw = mapped && store.getItem(mapped.key);
        return {
          current: store.getItem(storageKey("shell", key)),
          legacy: mapped && raw != null ? mapped.read(raw) : null,
        };
      },
      removeExpired(prefix: string, now: number) {
        const store = open("local");
        const keys = storageKey("shell", prefix);
        for (let index = (store.length ?? 0) - 1; index >= 0; index--) {
          const key = store.key?.(index);
          if (key?.startsWith(keys) && Number(store.getItem(key)) <= now) store.removeItem(key);
        }
      },
      removeLegacyTracertConsent(spmA: string | number, environment: string) {
        try {
          open("local").removeItem(`tracert:v1:${spmA}:${environment}:default:consent`);
        } catch {}
      },
    },
    forProduct: scoped,
  };
}

type Change = { key: string; value: string | null };
type PendingChange = Change | { key: string; value: (previous: string | null) => string | null };

const legacyWriteRevisions = new WeakMap<StorageBackend, number>();

function readForMerge(store: StorageBackend, key: string) {
  let revision: number | undefined;
  let previous: string | null;
  do {
    revision = legacyWriteRevisions.get(store);
    previous = store.getItem(key);
  } while (revision !== legacyWriteRevisions.get(store));
  return previous;
}

function apply(store: StorageBackend, { key, value }: Change) {
  if (value === null) store.removeItem(key);
  else store.setItem(key, value);
}

function commit(store: StorageBackend, changes: readonly PendingChange[]) {
  const applied: Change[] = [];
  try {
    for (const { key, value: next } of changes) {
      const merge = typeof next === "function";
      const previous = merge ? readForMerge(store, key) : store.getItem(key);
      const value = merge ? next(previous) : next;
      if (previous === value) continue;
      apply(store, { key, value });
      applied.push({ key, value: previous });
      if (merge) legacyWriteRevisions.set(store, (legacyWriteRevisions.get(store) ?? 0) + 1);
    }
  } catch (error) {
    for (const change of applied.toReversed()) apply(store, change);
    throw error;
  }
}
