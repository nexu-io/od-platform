import {
  isInAppPath,
  isPlainObject,
  type JsonObject,
  type PendingIntent,
  type SessionAccount,
} from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";
import { intentGeneration } from "./sync.ts";

type Storage = ReturnType<typeof createPersistence>["shell"];
type Generation = ReturnType<typeof intentGeneration>;
type Owner = { accountId: string; generation: string | null } | { accountId: null };
const guest: Owner = { accountId: null };
export const hadSessionKey = "auth.had-session";
const ownerKey = "auth.intent-owner";
const pendingKey = "auth.pending-intent";
const homeDraftKey = "auth.home-draft";
const homeOwnerKey = "auth.home-draft-owner";
const studioDraftsKey = "auth.studio-drafts";
const bindingPrefix = "auth.intent-binding.";
const lifetime = 30 * 60_000;
const draftFields = [
  "templateId",
  "instruction",
  "projectId",
  "homeDraftSnapshot",
  "autoResume",
] as const;

export function isPendingIntent(value: unknown): value is PendingIntent & Record<string, unknown> {
  return (
    isPlainObject(value) &&
    typeof value.action === "string" &&
    value.action.trim() !== "" &&
    isInAppPath(value.returnTo) &&
    (value.idempotencyKey === undefined || typeof value.idempotencyKey === "string") &&
    (value.data === undefined || isPlainObject(value.data))
  );
}

function decodeOwner(value: Record<string, unknown>, current: Generation): Owner | undefined {
  if (value.accountId === null) return guest;
  if (typeof value.accountId !== "string") return undefined;
  if (typeof value.generation === "string" || value.generation === null)
    return { accountId: value.accountId, generation: value.generation };
  if (
    value.generation === undefined &&
    (value.logoutAt === undefined || typeof value.logoutAt === "number")
  ) {
    const stamp = String(value.logoutAt ?? 0);
    let generation: string | null = `/${stamp}`;
    if (current?.legacyStamp === stamp) generation = current.id;
    else if (current?.stamp === stamp) generation = null;
    return { accountId: value.accountId, generation };
  }
  return undefined;
}

export function pendingIntents(storage: Storage, studio = false) {
  let confirmed: Owner | undefined;
  let interruptedBinding: string | undefined;
  const heldHomeDrafts = new Map<string, string>();

  function storedOwner(forLegacyIntent = false) {
    const raw = storage.get(ownerKey, "session");
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    if (!isPlainObject(value)) return undefined;
    if (!forLegacyIntent || value.legacyIntentOwner === undefined) return value;
    return isPlainObject(value.legacyIntentOwner) ? value.legacyIntentOwner : null;
  }

  function remembered(current: Generation, forLegacyIntent = false) {
    const value = storedOwner(forLegacyIntent);
    return value ? decodeOwner(value, current) : value;
  }

  function remember(owner: Owner, pendingOnHold = false) {
    let legacyIntentOwner: ReturnType<typeof storedOwner>;
    if (pendingOnHold) {
      try {
        legacyIntentOwner = storedOwner(true) ?? null;
      } catch {
        legacyIntentOwner = null;
      }
    }
    try {
      storage.set(ownerKey, JSON.stringify({ ...owner, legacyIntentOwner }), "session");
    } catch {
      if (pendingOnHold) {
        let previousAccountId: unknown;
        try {
          previousAccountId = storedOwner()?.accountId;
        } catch {
          previousAccountId = undefined;
        }
        if (previousAccountId === owner.accountId) return;
      }
      storage.remove(ownerKey, "session");
    }
  }

  function setAccount(account: SessionAccount, generation?: string) {
    confirmed = undefined;
    if (account.state === "signed-out") confirmed = guest;
    if (account.state === "signed-in" && account.user?.id)
      confirmed = { accountId: account.user.id, generation: generation ?? null };
    const owner = confirmed;
    if (studio && account.state !== "unavailable") reconcileHomeDraft(owner?.accountId);
    if (!owner) return;
    const current = intentGeneration(storage);
    if (owner.accountId !== null && (!current || owner.generation !== current.id)) {
      confirmed = { accountId: owner.accountId, generation: null };
      return;
    }
    const pending = read(current);
    remember(owner, pending === undefined);
    if (pending !== undefined && owner.accountId !== null) restore(pending);
  }

  function clear() {
    storage.remove(pendingKey, "session");
  }

  function discard() {
    storage.discard(pendingKey, "session");
  }

  function write(intent: PendingIntent, savedAt: number, owner: Owner, guestId?: string) {
    const draft = intent.data ?? {};
    const legacyFields = Object.fromEntries(
      draftFields.filter((key) => key in draft).map((key) => [key, draft[key]]),
    );
    storage.set(
      pendingKey,
      JSON.stringify({
        ...legacyFields,
        ...intent,
        savedAt,
        ...owner,
        ...(owner.accountId === null && { guestId: guestId ?? crypto.randomUUID() }),
      }),
      "session",
    );
  }

  function record(current = intentGeneration(storage), migrate = confirmed === undefined) {
    const raw = storage.get(pendingKey, "session", migrate);
    if (!raw) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      clear();
      return null;
    }
    if (
      !isPlainObject(value) ||
      typeof value.savedAt !== "number" ||
      Date.now() - value.savedAt >= lifetime ||
      !isPendingIntent(value)
    ) {
      clear();
      return null;
    }
    const savedAt = value.savedAt;
    let owner = decodeOwner(value, current);
    if (value.accountId === undefined) {
      const legacyOwner = remembered(current, true);
      owner = legacyOwner ?? undefined;
      if (
        legacyOwner === undefined &&
        storage.get(hadSessionKey, "session") !== "1" &&
        current?.id === "/0"
      )
        owner = guest;
    }
    if (!owner) return undefined;
    if (owner.accountId !== null) {
      if (confirmed && confirmed.accountId !== owner.accountId) {
        discard();
        return null;
      }
      if (!current || owner.generation === null) return undefined;
      if (owner.generation !== current.id) {
        discard();
        return null;
      }
    }
    const guestId = typeof value.guestId === "string" ? value.guestId : undefined;
    const bindingKey = bindingPrefix + (guestId ?? `legacy.${savedAt}`);
    if (
      owner.accountId === null &&
      (interruptedBinding === bindingKey || storage.get(bindingKey))
    ) {
      if (!guestId) {
        if (
          interruptedBinding === bindingKey &&
          reserveBinding(bindingKey, String(savedAt + lifetime))
        )
          interruptedBinding = undefined;
        return undefined;
      }
      discard();
      storage.remove(bindingKey);
      interruptedBinding = undefined;
      return null;
    }
    const legacyDraft: JsonObject = {};
    for (const field of draftFields) {
      const entry = value[field];
      if (typeof entry === "string" || typeof entry === "boolean" || entry === null)
        legacyDraft[field] = entry;
    }
    const { action, returnTo, idempotencyKey, data } = value;
    const intent: PendingIntent = {
      action,
      returnTo,
      ...(idempotencyKey !== undefined && { idempotencyKey }),
      ...(data !== undefined
        ? { data }
        : Object.keys(legacyDraft).length > 0 && { data: legacyDraft }),
    };
    return { intent, savedAt, owner, guestId, bindingKey };
  }

  function reserveBinding(key: string, expires: string) {
    try {
      storage.set(key, expires);
      return true;
    } catch {
      return false;
    }
  }

  function bind(pending: NonNullable<ReturnType<typeof record>>, owner: Owner) {
    const { guestId, bindingKey, intent, savedAt } = pending;
    const expires = String(savedAt + lifetime);
    try {
      storage.removeExpired(bindingPrefix, Date.now());
    } catch {
      // fail-open: The current draft can bind even if expired receipts remain.
    }
    const reserved = guestId && reserveBinding(bindingKey, expires);
    try {
      write(intent, savedAt, owner);
    } catch (error) {
      try {
        discard();
      } catch (cleanupError) {
        interruptedBinding = bindingKey;
        if (!reserved) reserveBinding(bindingKey, expires);
        throw cleanupError;
      }
      if (reserved) storage.remove(bindingKey);
      throw error;
    }
    if (reserved) storage.remove(bindingKey);
    return { ...pending, owner };
  }

  function read(current = intentGeneration(storage)) {
    if (confirmed?.accountId != null && (!current || confirmed.generation === null))
      return undefined;
    const pending = record(current);
    if (!pending) return pending;
    if (confirmed?.accountId != null) {
      if (confirmed.generation !== current?.id) return null;
      if (pending.owner.accountId === null) return bind(pending, confirmed);
      return pending.owner.generation === confirmed.generation ? pending : null;
    }
    return pending.owner.accountId === null ? pending : null;
  }

  function ownerForSave(): Owner {
    const current = intentGeneration(storage);
    const owner = confirmed ?? remembered(current) ?? record(current)?.owner;
    if (owner) {
      if (owner.accountId === null || owner.generation === current?.id) return owner;
    } else if (storage.get(hadSessionKey, "session") !== "1") return guest;
    throw new Error("The previous account must be confirmed before saving an intent");
  }

  function signOut(generation?: string) {
    const current = intentGeneration(storage);
    if (generation) {
      if (!current) {
        confirmed = undefined;
        return;
      }
      if (generation !== current.id) return;
      const owner = confirmed ?? remembered(current);
      if (owner?.accountId != null && owner.generation === current.id) return;
    } else {
      confirmed = guest;
    }
    const pending = record(current, false);
    if (pending && pending.owner.accountId !== null) discard();
    confirmed = guest;
    if (pending !== undefined) remember(guest);
  }

  function hasDraft() {
    const data = record()?.intent.data;
    if (data && (data.instruction || data.templateId || data.homeDraftSnapshot)) return true;
    if (storage.get(homeDraftKey)?.trim()) return true;
    const raw = storage.get(studioDraftsKey, "session");
    if (!raw) return false;
    try {
      const drafts: unknown = JSON.parse(raw);
      return (
        isPlainObject(drafts) &&
        Object.values(drafts).some(
          (draft: unknown) =>
            isPlainObject(draft) &&
            ((typeof draft.prompt === "string" && draft.prompt.trim() !== "") ||
              (Array.isArray(draft.references) && draft.references.length > 0) ||
              (isPlainObject(draft.relight) && Object.keys(draft.relight).length > 0) ||
              (isPlainObject(draft.videoChoices) && Object.keys(draft.videoChoices).length > 0)),
        )
      );
    } catch {
      // fail-open: an unreadable legacy draft cannot be offered for recovery.
      return false;
    }
  }

  function reconcileHomeDraft(accountId?: string | null) {
    const previous = storage.get(homeOwnerKey);
    if (previous === accountId) return;
    const key = (id: string) => homeDraftKey + "." + id;
    if (previous) {
      const snapshot = storage.get(homeDraftKey);
      if (snapshot) {
        try {
          storage.set(key(previous), snapshot, "session");
          heldHomeDrafts.delete(previous);
        } catch {
          heldHomeDrafts.set(previous, snapshot);
        }
        storage.discard(homeDraftKey, "local");
      }
      storage.remove(homeOwnerKey);
    }
    if (!accountId || storage.get(homeDraftKey)) return;
    const saved = heldHomeDrafts.get(accountId) ?? storage.get(key(accountId), "session");
    if (saved) {
      storage.set(homeOwnerKey, accountId);
      storage.set(homeDraftKey, saved);
      heldHomeDrafts.delete(accountId);
      storage.remove(key(accountId), "session");
    }
  }

  function restore(pending = read()) {
    const snapshot = pending?.intent.data?.homeDraftSnapshot;
    if (typeof snapshot === "string" && snapshot && !storage.get(homeDraftKey)) {
      if (studio && confirmed?.accountId) storage.set(homeOwnerKey, confirmed.accountId);
      storage.set(homeDraftKey, snapshot);
    }
  }

  function cancel() {
    const pending = record();
    if (!pending) return;
    const { intent, savedAt } = pending;
    if (intent.data?.instruction || intent.data?.homeDraftSnapshot) {
      write(
        { ...intent, data: { ...intent.data, autoResume: false } },
        savedAt,
        pending.owner,
        pending.guestId,
      );
    } else {
      clear();
    }
  }

  return {
    setAccount,
    signOut,
    save: (intent: PendingIntent) => write(intent, Date.now(), ownerForSave()),
    read: () => read() ?? null,
    clear,
    reconcile: () => {
      record();
    },
    cancel,
    restore,
    hasDraft,
  };
}
