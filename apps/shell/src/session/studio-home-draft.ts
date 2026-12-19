import { isPlainObject, type SessionAccount } from "@opendesignai/contracts";
import type { ShellStorage } from "../storage/preference.ts";

export const homeDraftKey = "auth.home-draft";
const carryKey = "auth.studio-home-carry";
const ownerKey = "auth.home-draft-owner";
const archive = (id: string) => homeDraftKey + "." + id;

export function studioHomeDraft(storage: ShellStorage) {
  function save(id: string, value: string) {
    const key = archive(id);
    try {
      storage.set(key, value);
    } catch {
      try {
        storage.set(key, value, "session");
        storage.remove(key);
      } catch {
        console.warn("Studio could not archive the active draft in either storage area.");
        return false;
      }
      return true;
    }
    storage.remove(key, "session");
    return true;
  }

  function restore(id: string, snapshot: string) {
    if (storage.get(homeDraftKey)) return;
    storage.setOwned(homeDraftKey, snapshot, ownerKey, id);
    save(id, snapshot);
  }

  function isolate(value: string) {
    const key = "auth.home-draft-unowned." + crypto.randomUUID();
    try {
      storage.set(key, value);
    } catch {
      try {
        storage.set(key, value, "session");
      } catch {
        console.warn("Studio could not isolate the previous draft.");
        return false;
      }
    }
    return true;
  }

  function reconcile(id?: string | null, retry = true): false | undefined {
    const previous = storage.get(ownerKey);
    if (previous && previous === id) return;
    const { current, legacy } = storage.localCopies(homeDraftKey);
    if (previous) {
      const original = storage.get(archive(previous)) ?? storage.get(archive(previous), "session");
      let value = legacy ?? current;
      if (legacy && current && legacy !== current) {
        if (legacy === original) value = current;
        else if (current !== original && !isolate(current)) return false;
      }
      if (value) {
        if (!save(previous, value)) return false;
      } else {
        storage.remove(archive(previous));
        storage.remove(archive(previous), "session");
      }
    } else {
      if (current && !isolate(current)) return false;
      if (legacy && legacy !== current && !isolate(legacy)) return false;
    }
    const latest = storage.localCopies(homeDraftKey);
    if (storage.get(ownerKey) !== previous) return false;
    if (latest.current !== current || latest.legacy !== legacy) {
      return retry ? reconcile(id, false) : false;
    }
    if (current !== null || legacy !== null) storage.discard(homeDraftKey, "local");
    if (previous) storage.remove(ownerKey);
    if (!id) return;
    const saved = storage.get(archive(id)) ?? storage.get(archive(id), "session");
    if (saved) restore(id, saved);
  }

  function receive(account: SessionAccount) {
    if (account.state !== "signed-in" || !account.user?.id || !account.workspace?.id) return;
    const id = account.user.id;
    const raw = storage.get(carryKey, "session");
    if (!raw) return;
    const value: unknown = JSON.parse(raw);
    if (
      !isPlainObject(value) ||
      typeof value.time !== "number" ||
      value.time > Date.now() ||
      Date.now() - value.time >= 1800000
    ) {
      storage.remove(carryKey, "session");
      return;
    }
    if (
      !isPlainObject(value.owner) ||
      value.owner.id !== id ||
      value.owner.scope !== id + ":" + account.workspace.id ||
      typeof value.home !== "string" ||
      !value.home ||
      storage.get(homeDraftKey) ||
      storage.get(ownerKey) ||
      storage.get(archive(id)) ||
      storage.get(archive(id), "session")
    ) {
      storage.remove(carryKey, "session");
      return;
    }
    try {
      restore(id, value.home);
      if (storage.get(ownerKey) !== id || storage.get(homeDraftKey) !== value.home) return false;
      storage.remove(carryKey, "session");
    } catch {
      console.warn("Studio kept the carried draft for another attempt.");
      return false;
    }
  }
  return { restore, reconcile, receive };
}
