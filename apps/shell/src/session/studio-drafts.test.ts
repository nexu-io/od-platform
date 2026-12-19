import { storageKey } from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { pendingIntents } from "./intents.ts";
import { memoryStore, persistence } from "./session.fixture.ts";
import { intentGeneration } from "./sync.ts";

const home = "auth.home-draft";
const legacy = "motion.home.draft.v1";

function tab(local: ReturnType<typeof memoryStore>, studio = true) {
  const storage = persistence(local);
  const intents = pendingIntents(storage, studio);
  function login(id: string) {
    intents.setAccount({ state: "signed-in", user: { id } }, intentGeneration(storage)?.id);
  }
  function restore(id: string, snapshot: string) {
    login(id);
    intents.save({
      action: "create",
      returnTo: "/studio/game/",
      data: { homeDraftSnapshot: snapshot },
    });
    login(id);
    expect(storage.get(home)).toBe(snapshot);
    expect(local.getItem(legacy)).toBe(snapshot);
    intents.clear();
  }
  return { storage, login, restore };
}

it("restores the owner's draft after a different tab handles the account switch first", () => {
  const local = memoryStore();
  const first = tab(local);
  first.restore("alice", "draft-a");
  const second = tab(local);
  second.login("alice");
  second.login("bob");
  first.login("bob");
  expect(first.storage.get(home)).toBeNull();
  expect(local.getItem(legacy)).toBeNull();
  first.login("alice");
  expect(first.storage.get(home)).toBe("draft-a");
  expect(local.getItem(legacy)).toBe("draft-a");
});

it("isolates an unowned pre-Studio snapshot before restoring Bob's draft", () => {
  const local = memoryStore();
  tab(local, false).restore("alice", "pre-owner");
  const write = vi.spyOn(local, "setItem");
  const current = tab(local);
  current.restore("bob", "draft-b");
  expect(
    write.mock.calls.some(([key, value]) => key.includes("unowned") && value.includes("pre-owner")),
  ).toBe(true);
  current.login("alice");
  expect(current.storage.get(home)).toBeNull();
  expect(local.getItem(legacy)).toBeNull();
});

it("preserves a newer legacy draft when the scoped copy is older", () => {
  const local = memoryStore();
  const first = tab(local);
  first.restore("alice", "revision-1");
  local.setItem(legacy, "revision-2");
  first.login("bob");
  expect(local.getItem(legacy)).toBeNull();
  const another = tab(local);
  another.login("alice");
  expect(another.storage.get(home)).toBe("revision-2");
  expect(local.getItem(legacy)).toBe("revision-2");
});

it("keeps the editable copy and blocks the switch when neither archive can be written", () => {
  const local = memoryStore();
  const first = tab(local);
  const set = first.storage.set;
  vi.spyOn(first.storage, "set").mockImplementation((key, ...args) => {
    if (key === home + ".alice") throw new Error("quota");
    return set(key, ...args);
  });
  first.restore("alice", "draft-a");
  local.setItem(legacy, "latest");
  const switched = pendingIntents(first.storage, true).setAccount({
    state: "signed-in",
    user: { id: "bob" },
  });
  expect(switched).toBe(false);
  expect(local.getItem(legacy)).toBe("latest");
  expect(first.storage.get(home + "-owner")).toBe("alice");
  expect(first.storage.get(home + ".alice")).toBeNull();
  tab(local).login("alice");
  expect(local.getItem(legacy)).toBe("latest");
});

it("recovers an older tab-only archive only for its account", () => {
  const local = memoryStore();
  const first = tab(local);
  first.storage.set(home + ".alice", "previous", "session");
  first.login("bob");
  expect(local.getItem(legacy)).toBeNull();
  first.login("alice");
  expect(local.getItem(legacy)).toBe("previous");
  expect(first.storage.get(home + ".alice", "session")).toBeNull();
});

it("checks the legacy contents again before clearing a shared draft", () => {
  const local = memoryStore();
  const first = tab(local);
  first.restore("alice", "revision-1");
  const set = first.storage.set;
  const changed = vi.spyOn(first.storage, "set").mockImplementation((key, ...args) => {
    if (key === home + ".alice") local.setItem(legacy, "revision-2");
    return set(key, ...args);
  });
  first.login("bob");
  expect(local.getItem(legacy)).toBeNull();
  expect(first.storage.get(home)).toBeNull();
  changed.mockRestore();
  first.login("alice");
  expect(first.storage.get(home)).toBe("revision-2");
});

it("keeps an updated scoped draft instead of replacing it with the previous legacy copy", () => {
  const local = memoryStore();
  const first = tab(local);
  first.restore("alice", "revision-1");
  local.setItem(storageKey("shell", home), "revision-2");
  first.login("bob");
  first.login("alice");
  expect(first.storage.get(home)).toBe("revision-2");
  expect(local.getItem(legacy)).toBe("revision-2");
});

it.each([storageKey("shell", home), legacy, storageKey("shell", home + "-owner")])(
  "retains the only archive if writing %s fails until another tab changes accounts",
  (key) => {
    const local = memoryStore();
    const first = tab(local);
    first.restore("alice", "important");
    first.login("bob");
    const set = local.setItem;
    const blocked = vi.spyOn(local, "setItem").mockImplementation((k, v) => {
      if (k === key) throw new DOMException("full", "QuotaExceededError");
      set(k, v);
    });
    expect(() => first.login("alice")).toThrow("full");
    const other = tab(local);
    other.login("bob");
    expect(first.storage.get(home + ".alice")).toBe("important");
    expect(first.storage.get(home)).toBeNull();
    expect(local.getItem(legacy)).toBeNull();
    blocked.mockRestore();
    other.login("alice");
    expect(first.storage.get(home)).toBe("important");
    expect(local.getItem(legacy)).toBe("important");
  },
);

it("keeps an oversized edit through a quota error, a reload and a second login", () => {
  const local = memoryStore();
  const session = memoryStore();
  tab(local).restore("alice", "older");
  const edit = "稿".repeat(90_000);
  local.setItem(legacy, edit);
  const set = local.setItem;
  const block = vi.spyOn(local, "setItem").mockImplementation((key, value) => {
    if (key === storageKey("shell", home + ".alice")) throw new Error("quota");
    set(key, value);
  });
  const store = persistence(local, session);
  pendingIntents(store, true).setAccount({ state: "signed-in", user: { id: "bob" } });
  expect(local.getItem(legacy)).toBeNull();
  expect(store.get(home + ".alice", "session") === edit).toBe(true);
  block.mockRestore();
  pendingIntents(persistence(local, session), true).setAccount({
    state: "signed-in",
    user: { id: "alice" },
  });
  expect(local.getItem(legacy) === edit).toBe(true);
  expect(store.get(home + ".alice", "session")).toBeNull();
});

it("requires the verified workspace and an empty editor before consuming a carried draft", () => {
  const store = persistence();
  const key = "auth.studio-home-carry";
  const raw = JSON.stringify({
    owner: { id: "alice", scope: "alice:w" },
    home: "original",
    time: Date.now(),
  });
  store.set(key, raw, "session");
  const login = (id: string, workspace: string) =>
    pendingIntents(store, true).setAccount(
      {
        state: "signed-in",
        user: { id },
        workspace: { id: workspace, name: "team", role: "owner" },
      },
      intentGeneration(store)?.id,
    );
  login("bob", "w");
  expect(store.get(key, "session")).toBeNull();
  store.set(key, raw, "session");
  login("alice", "other");
  expect(store.get(home)).toBeNull();
  expect(store.get(key, "session")).toBeNull();
  store.set(key, raw, "session");
  login("alice", "w");
  expect(store.get(home)).toBe("original");
  expect(store.get(key, "session")).toBeNull();
  store.set(key, raw.replace("original", "later"), "session");
  login("alice", "w");
  expect(store.get(home)).toBe("original");
  expect(store.get(key, "session")).toBeNull();
});
