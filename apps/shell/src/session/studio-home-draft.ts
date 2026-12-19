import { isPlainObject, type SessionAccount } from "@opendesignai/contracts";
import type { ShellStorage } from "../storage/preference.ts";

export const homeDraftKey = "auth.home-draft";
const carryKey = "auth.studio-home-carry";
const ownerKey = "auth.home-draft-owner";
const archive = (id: string) => homeDraftKey + "." + id;

export function studioHomeDraft(storage: ShellStorage) {
  const held = new Map<string, string>();

  function save(id: string, value: string) {
    const key = archive(id);
    try {
      storage.set(key, value);
    } catch {
      try {
        storage.set(key, value, "session");
        storage.remove(key);
        held.delete(id);
      } catch {
        held.set(id, value);
      }
      return;
    }
    held.delete(id);
    storage.remove(key, "session");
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
        storage.remove(archive(previous), "session");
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
    }
  }
  function receive(account: SessionAccount) {
    if (account.state !== "signed-in" || !account.user?.id || !account.workspace?.id) return;
    const id = account.user.id;
    const raw = storage.get(carryKey, "session");
    if (!raw) return;
    const value: unknown = JSON.parse(raw);
    if (
      !isPlainObject(value) ||
      !isPlainObject(value.owner) ||
      value.owner.id !== id ||
      value.owner.scope !== id + ":" + account.workspace.id ||
      typeof value.home !== "string" ||
      !value.home ||
      typeof value.time !== "number" ||
      value.time > Date.now() ||
      Date.now() - value.time >= 1800000 ||
      storage.get(homeDraftKey) ||
      storage.get(ownerKey) ||
      storage.get(archive(id)) ||
      held.has(id)
    )
      return;
    restore(id, value.home);
    if (storage.get(ownerKey) === id && storage.get(homeDraftKey) === value.home)
      storage.remove(carryKey, "session");
  }
  return { restore, reconcile, receive };
}
