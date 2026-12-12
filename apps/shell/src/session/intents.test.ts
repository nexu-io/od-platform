import { storageKey, type StorageArea } from "@opendesignai/contracts";
import { describe, expect, it } from "vitest";
import { createPersistence } from "../storage/persistence.ts";
import { pendingIntents } from "./intents.ts";

function setup() {
  const stores = { local: new Map<string, string>(), session: new Map<string, string>() };
  const storage = createPersistence({
    dualWrite: false,
    open(area: StorageArea) {
      const entries = stores[area];
      return {
        getItem: (key) => entries.get(key) ?? null,
        setItem: (key, value) => entries.set(key, value),
        removeItem: (key) => entries.delete(key),
      };
    },
  }).shell;
  return { storage, stores, intents: pendingIntents(storage) };
}

describe("pending intents", () => {
  it("does not report a draft from malformed legacy studio data", () => {
    const { intents, storage } = setup();
    storage.set("auth.studio-drafts", "{", "session");
    expect(intents.hasDraft()).toBe(false);
  });

  it("migrates an existing draft and restores its home snapshot", () => {
    const { intents, stores, storage } = setup();
    const draft = {
      action: "create_project",
      returnTo: "/motion",
      idempotencyKey: "previous-draft",
      instruction: "A comet",
      homeDraftSnapshot: '{"prompt":"A comet"}',
      autoResume: true,
      savedAt: Date.now(),
    };
    const raw = JSON.stringify(draft);
    stores.session.set("openmotion.auth.pending-draft.v1", raw);
    expect(intents.read()?.intent).toEqual({
      action: draft.action,
      returnTo: draft.returnTo,
      idempotencyKey: draft.idempotencyKey,
      data: {
        instruction: draft.instruction,
        homeDraftSnapshot: draft.homeDraftSnapshot,
        autoResume: true,
      },
    });
    expect(stores.session.get(storageKey("shell", "auth.pending-intent"))).toBe(raw);
    expect(stores.session.get("openmotion.auth.pending-draft.v1")).toBe(raw);
    intents.restore();
    expect(storage.get("auth.home-draft")).toBe(draft.homeDraftSnapshot);
    intents.cancel();
    expect(intents.read()?.intent.data).toMatchObject({
      instruction: "A comet",
      autoResume: false,
    });
    expect(intents.read()?.savedAt).toBe(draft.savedAt);
  });

  it.each(["/alpha/explore", "/game/app/play"])(
    "round trips a bounded opaque payload for %s without legacy side effects",
    (returnTo) => {
      const { intents, storage } = setup();
      const intent = {
        action: "resume",
        returnTo,
        data: {
          instruction: "literal product field",
          homeDraftSnapshot: "opaque",
          nested: { count: 2 },
        },
      };
      intents.save(intent);
      expect(intents.read()?.intent).toEqual(intent);
      expect(intents.hasDraft()).toBe(true);
      intents.restore();
      expect(storage.get("auth.home-draft")).toBeNull();
      intents.cancel();
      expect(intents.read()?.intent).toEqual(intent);
      expect(() => intents.save({ ...intent, data: { value: "x".repeat(256 * 1024) } })).toThrow(
        "Invalid pending intent",
      );
    },
  );

  it("expires the migrated intent without reviving the untouched legacy copy", () => {
    const { intents, stores } = setup();
    const raw = JSON.stringify({
      action: "generic",
      returnTo: "/motion",
      idempotencyKey: "expired-draft",
      savedAt: Date.now() - 31 * 60_000,
    });
    stores.session.set("openmotion.auth.pending-draft.v1", raw);
    expect(intents.read()).toBeNull();
    expect(intents.read()).toBeNull();
    expect(stores.session.has(storageKey("shell", "auth.pending-intent"))).toBe(false);
    expect(stores.session.get("openmotion.auth.pending-draft.v1")).toBe(raw);
  });
});
