import type { ShellStorage } from "../storage/preference.ts";

export const homeDraftKey = "auth.home-draft";
const ownerKey = "auth.home-draft-owner";
const archive = (id: string) => homeDraftKey + "." + id;

export function studioHomeDraft(storage: ShellStorage) {
  const held = new Map<string, string>();

  function save(id: string, value: string) {
    try {
      storage.set(archive(id), value);
      held.delete(id);
    } catch {
      held.set(id, value);
    }
  }

  function restore(id: string, snapshot: string) {
    if (storage.get(homeDraftKey)) return;
    storage.set(ownerKey, id);
    storage.set(homeDraftKey, snapshot);
    save(id, snapshot);
  }

  function isolate(value: string) {
    const key = "auth.home-draft-unowned." + crypto.randomUUID();
    try {
      storage.set(key, value);
    } catch {
      storage.set(key, value, "session");
    }
  }

  function reconcile(id?: string | null, retry = true) {
    const previous = storage.get(ownerKey);
    if (previous && previous === id) return;
    const { current, legacy } = storage.localCopies(homeDraftKey);
    if (previous) {
      const original = held.get(previous) ?? storage.get(archive(previous));
      let value = legacy ?? current;
      if (legacy && current && legacy !== current) {
        if (legacy === original) value = current;
        else if (current !== original) isolate(current);
      }
      if (value) save(previous, value);
      else {
        held.delete(previous);
        storage.remove(archive(previous));
      }
    } else {
      if (current) isolate(current);
      if (legacy && legacy !== current) isolate(legacy);
    }
    const latest = storage.localCopies(homeDraftKey);
    if (storage.get(ownerKey) !== previous) return;
    if (latest.current !== current || latest.legacy !== legacy) {
      if (retry) reconcile(id, false);
      return;
    }
    if (current !== null || legacy !== null) storage.discard(homeDraftKey, "local");
    if (previous) storage.remove(ownerKey);
    if (!id) return;
    const saved = held.get(id) ?? storage.get(archive(id)) ?? storage.get(archive(id), "session");
    if (saved) {
      restore(id, saved);
      storage.remove(archive(id), "session");
    }
  }
  return { restore, reconcile };
}
