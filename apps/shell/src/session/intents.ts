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
type Owner = { accountId: string; generation: string | null } | { accountId: null };
const guest: Owner = { accountId: null };
export const hadSessionKey = "auth.had-session";
const ownerKey = "auth.intent-owner";
const pendingKey = "auth.pending-intent";
const homeDraftKey = "auth.home-draft";
const studioDraftsKey = "auth.studio-drafts";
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

function decodeOwner(value: Record<string, unknown>): Owner | undefined {
  if (value.accountId === null) return guest;
  if (typeof value.accountId !== "string") return undefined;
  if (typeof value.generation === "string" || value.generation === null)
    return { accountId: value.accountId, generation: value.generation };
  if (
    value.generation === undefined &&
    (value.logoutAt === undefined || typeof value.logoutAt === "number")
  )
    return { accountId: value.accountId, generation: `/${value.logoutAt ?? 0}` };
  return undefined;
}

export function pendingIntents(storage: Storage) {
  let confirmed: Owner | undefined;

  function remembered(): Owner | undefined {
    const raw = storage.get(ownerKey, "session");
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    return isPlainObject(value) ? decodeOwner(value) : undefined;
  }

  function remember(owner: Owner) {
    try {
      storage.set(ownerKey, JSON.stringify(owner), "session");
    } catch {
      storage.remove(ownerKey, "session");
    }
  }

  function setAccount(account: SessionAccount, generation?: string) {
    confirmed = undefined;
    if (account.state === "signed-out") confirmed = guest;
    if (account.state === "signed-in" && account.user?.id)
      confirmed = { accountId: account.user.id, generation: generation ?? null };
    const owner = confirmed;
    if (!owner) return;
    let pending = null;
    try {
      if (
        owner.accountId !== null &&
        owner.generation !== null &&
        owner.generation !== intentGeneration(storage)
      ) {
        confirmed = undefined;
        return;
      }
      pending = read();
    } catch {
      discard();
    }
    remember(owner);
    if (owner.accountId !== null) restore(pending);
  }

  function clear() {
    storage.remove(pendingKey, "session");
  }

  function discard() {
    storage.discard(pendingKey, "session");
  }

  function write(intent: PendingIntent, savedAt: number, owner: Owner) {
    const draft = intent.data ?? {};
    const legacyFields = Object.fromEntries(
      draftFields.filter((key) => key in draft).map((key) => [key, draft[key]]),
    );
    storage.set(
      pendingKey,
      JSON.stringify({ ...legacyFields, ...intent, savedAt, ...owner }),
      "session",
    );
  }

  function record() {
    const raw = storage.get(pendingKey, "session");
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
    let owner = decodeOwner(value);
    if (value.accountId === undefined) {
      owner = remembered();
      if (
        !owner &&
        storage.get(hadSessionKey, "session") !== "1" &&
        intentGeneration(storage) === "/0"
      )
        owner = guest;
    }
    if (
      !owner ||
      (owner.accountId !== null &&
        (owner.generation !== intentGeneration(storage) ||
          (confirmed && confirmed.accountId !== owner.accountId)))
    ) {
      discard();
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
    return { intent, savedAt, owner };
  }

  function read() {
    const pending = record();
    if (!pending) return null;
    if (confirmed?.accountId != null) {
      if (pending.owner.accountId === null) {
        try {
          if (confirmed.generation === null) throw new Error("Unknown logout generation");
          if (confirmed.generation !== intentGeneration(storage)) return null;
          write(pending.intent, pending.savedAt, confirmed);
        } catch (error) {
          discard();
          throw error;
        }
        pending.owner = confirmed;
      }
      return pending.owner.generation === confirmed.generation ? pending : null;
    }
    return pending.owner.accountId === null ? pending : null;
  }

  function ownerForSave(): Owner {
    const owner = confirmed ?? remembered() ?? record()?.owner;
    if (owner) {
      if (owner.accountId === null || owner.generation === intentGeneration(storage)) return owner;
    } else if (storage.get(hadSessionKey, "session") !== "1") return guest;
    throw new Error("The previous account must be confirmed before saving an intent");
  }

  function signOut(generation?: string) {
    if (generation) {
      const owner = confirmed ?? remembered();
      if (owner?.accountId != null && owner.generation === generation) return;
    }
    let keepGuest = false;
    try {
      keepGuest = record()?.owner.accountId === null;
    } finally {
      confirmed = guest;
      if (!keepGuest) discard();
      remember(guest);
    }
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
      return false;
    }
  }

  function restore(pending = read()) {
    const snapshot = pending?.intent.data?.homeDraftSnapshot;
    if (typeof snapshot === "string" && snapshot && !storage.get(homeDraftKey))
      storage.set(homeDraftKey, snapshot);
  }

  function cancel() {
    const pending = record();
    if (!pending) return;
    const { intent, savedAt } = pending;
    if (intent.data?.instruction || intent.data?.homeDraftSnapshot) {
      write({ ...intent, data: { ...intent.data, autoResume: false } }, savedAt, pending.owner);
    } else {
      clear();
    }
  }

  return {
    setAccount,
    signOut,
    save: (intent: PendingIntent) => write(intent, Date.now(), ownerForSave()),
    read,
    clear,
    reconcile: () => {
      record();
    },
    cancel,
    restore,
    hasDraft,
  };
}
