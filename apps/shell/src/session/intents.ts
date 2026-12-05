import {
  isInAppPath,
  isPlainObject,
  type JsonObject,
  type PendingIntent,
} from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type Storage = ReturnType<typeof createPersistence>["shell"];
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

export function pendingIntents(storage: Storage) {
  function clear() {
    storage.remove(pendingKey, "session");
  }

  function save(intent: PendingIntent, savedAt = Date.now()) {
    const draft = intent.data ?? {};
    const legacyFields = Object.fromEntries(
      draftFields.filter((key) => key in draft).map((key) => [key, draft[key]]),
    );
    storage.set(pendingKey, JSON.stringify({ ...legacyFields, ...intent, savedAt }), "session");
  }

  function read() {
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
    return { intent, savedAt };
  }

  function hasDraft() {
    const data = read()?.intent.data;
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
    const pending = read();
    if (!pending) return;
    const { intent, savedAt } = pending;
    if (intent.data?.instruction || intent.data?.homeDraftSnapshot) {
      save({ ...intent, data: { ...intent.data, autoResume: false } }, savedAt);
    } else {
      clear();
    }
  }

  return { save, read, clear, cancel, restore, hasDraft };
}
