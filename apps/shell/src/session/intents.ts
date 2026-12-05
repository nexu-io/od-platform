import {
  isInAppPath,
  isPlainObject,
  type JsonObject,
  type PendingIntent,
  type SessionAccount,
} from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type Storage = ReturnType<typeof createPersistence>["shell"];
type IntentOwner = { accountId: string | null | undefined; logoutAt: number };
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

export function pendingIntents(storage: Storage, logoutTime = () => 0) {
  let confirmed: string | null | undefined;
  let lastOwner: IntentOwner | undefined;

  function setAccount(account: SessionAccount) {
    confirmed = account.state === "signed-out" ? null : account.user?.id;
    if (confirmed === undefined) return;
    lastOwner = { accountId: confirmed, logoutAt: logoutTime() };
    if (confirmed === null) {
      storage.remove(ownerKey, "session");
      return;
    }
    try {
      storage.set(ownerKey, JSON.stringify(lastOwner), "session");
    } catch (error) {
      storage.remove(ownerKey, "session");
      throw error;
    }
  }

  function clear() {
    storage.remove(pendingKey, "session");
  }

  function discard() {
    storage.discard(pendingKey, "session");
  }

  function write(intent: PendingIntent, savedAt: number, { accountId, logoutAt }: IntentOwner) {
    const draft = intent.data ?? {};
    const legacyFields = Object.fromEntries(
      draftFields.filter((key) => key in draft).map((key) => [key, draft[key]]),
    );
    storage.set(
      pendingKey,
      JSON.stringify({ ...legacyFields, ...intent, savedAt, accountId, logoutAt }),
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
    const logoutAt = logoutTime();
    const owner = value.accountId;
    const signedOutSinceSave =
      typeof value.logoutAt === "number"
        ? value.logoutAt < logoutAt
        : logoutAt > 0 && savedAt <= logoutAt;
    if (
      (owner !== null && signedOutSinceSave) ||
      (owner != null &&
        (typeof owner !== "string" || (confirmed !== undefined && owner !== confirmed)))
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
    return { intent, savedAt, accountId: owner, logoutAt };
  }

  function read() {
    const pending = record();
    if (!pending || (typeof pending.accountId === "string" && confirmed === undefined)) return null;
    if (typeof confirmed === "string" && pending.accountId !== confirmed) {
      pending.accountId = confirmed;
      try {
        write(pending.intent, pending.savedAt, pending);
      } catch (error) {
        discard();
        throw error;
      }
    }
    return pending;
  }

  function ownerForSave(): IntentOwner {
    if (lastOwner) return lastOwner;
    const raw = storage.get(ownerKey, "session");
    if (raw) {
      const saved: unknown = JSON.parse(raw);
      if (
        isPlainObject(saved) &&
        typeof saved.accountId === "string" &&
        typeof saved.logoutAt === "number"
      )
        return { accountId: saved.accountId, logoutAt: saved.logoutAt };
    }
    const previous = record();
    if (previous && previous.accountId !== undefined) return previous;
    if (storage.get(hadSessionKey, "session") === "1")
      throw new Error("The previous account must be confirmed before saving an intent");
    return { accountId: null, logoutAt: logoutTime() };
  }

  function signOut() {
    let guest = false;
    try {
      guest = record()?.accountId === null;
    } finally {
      if (!guest) discard();
      setAccount({ state: "signed-out" });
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

  function restore() {
    const snapshot = read()?.intent.data?.homeDraftSnapshot;
    if (typeof snapshot === "string" && snapshot && !storage.get(homeDraftKey))
      storage.set(homeDraftKey, snapshot);
  }

  function cancel() {
    const pending = record();
    if (!pending) return;
    const { intent, savedAt } = pending;
    if (intent.data?.instruction || intent.data?.homeDraftSnapshot) {
      write({ ...intent, data: { ...intent.data, autoResume: false } }, savedAt, pending);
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
