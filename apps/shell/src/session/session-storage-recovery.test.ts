// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import {
  example,
  memoryStore,
  noTrack,
  persistence,
  setup,
  stubService,
} from "./session.fixture.ts";
import { sessionSync } from "./sync.ts";

const account = { authenticated: true as const, user: { id: "user-a" } };

function deny() {
  throw new DOMException("Read only", "SecurityError");
}

it.each([
  { failed: "", skew: 0 },
  { failed: "auth.sync", skew: 0 },
  { failed: "auth.sync", skew: -10 },
  { failed: "auth.logout-sync", skew: 0 },
  { failed: "auth.intent-generation", skew: 10 },
])(
  "keeps new work when two publishers deliver logout last (failed=$failed, login clock offset=$skew)",
  async ({ failed, skew }) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100000);
    const channel = new EventTarget();
    const messages: unknown[] = [];
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        addEventListener = channel.addEventListener.bind(channel);
        postMessage(value: unknown) {
          messages.push(value);
        }
      },
    );
    const service = stubService();
    const shared = memoryStore();
    const tabStorage = persistence(shared);
    const reader = setup({ storage: tabStorage, track: noTrack }).session;
    reader.start();
    await reader.getAccount();
    const writer = persistence(shared);
    const publish = sessionSync(writer, () => {});
    publish.start();
    const set = writer.set;
    const quota = vi.spyOn(writer, "set").mockImplementation((key, ...args) => {
      if (key === failed) throw new DOMException("Full", "QuotaExceededError");
      return set(key, ...args);
    });
    publish.publish("logout");
    quota.mockRestore();
    expect(
      writer.get(
        failed === "auth.intent-generation" ? "auth.logout-sync" : "auth.intent-generation",
      ),
    ).toBeTruthy();
    now.mockReturnValue(100000 + skew);
    service.setAccount(account);
    const loginPeer = sessionSync(persistence(shared), () => {});
    loginPeer.start();
    loginPeer.publish("login");
    expect(messages).toHaveLength(2);
    channel.dispatchEvent(new MessageEvent("message", { data: messages[1] }));
    expect((await reader.getAccount()).state).toBe("signed-in");
    reader.intents.save(example);
    expect(reader.intents.read()?.intent).toEqual(example);
    channel.dispatchEvent(new MessageEvent("message", { data: messages[0] }));
    expect((await reader.getAccount()).state).toBe("signed-in");
    expect(reader.intents.read()?.intent).toEqual(example);
  },
);

it.each(["none", "same millisecond", "later"] as const)(
  "checks a pre-upgrade account record after another logout: %s",
  async (nextLogout) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100000);
    const service = stubService();
    const shared = memoryStore();
    const storage = persistence(shared);
    const peer = setup({ storage: persistence(shared), track: noTrack }).session;
    await peer.signOut();
    const logoutAt = Number(storage.get("auth.logout-sync"));
    expect(logoutAt).toBeGreaterThan(0);
    const owner = { accountId: "user-a", logoutAt };
    storage.set("auth.intent-owner", JSON.stringify(owner), "session");
    storage.set(
      "auth.pending-intent",
      JSON.stringify({ ...example, ...owner, savedAt: Date.now() }),
      "session",
    );
    if (nextLogout !== "none") {
      if (nextLogout === "later") now.mockReturnValue(100010);
      await peer.signOut();
    }
    service.setAccount(account);
    const next = setup({ storage, track: noTrack }).session;
    expect((await next.getAccount()).user?.id).toBe("user-a");
    expect(next.intents.read()?.intent ?? null).toEqual(nextLogout === "none" ? example : null);
  },
);

it("restores two independent guest actions after simultaneous reload with a third revoked tab", async () => {
  const service = stubService();
  const local = memoryStore();
  const stores = [persistence(local), persistence(local), persistence(local)] as const;
  const owner = setup({ storage: stores[0], track: noTrack }).session;
  const guestA = setup({ storage: stores[1], track: noTrack }).session;
  const guestB = setup({ storage: stores[2], track: noTrack }).session;
  await owner.getAccount();
  owner.intents.save({ ...example, action: "old" });
  service.setAccount(null);
  stores[0].set("auth.silent-opt-out", "1");
  await Promise.all([guestA.getAccount(), guestB.getAccount()]);
  guestA.intents.save({ ...example, action: "left" });
  guestB.intents.save({ ...example, action: "right" });
  await setup({ storage: persistence(local), track: noTrack }).session.signOut();
  service.setAccount(account);
  const tabs = stores.map((storage) => setup({ storage, track: noTrack }).session);
  tabs.forEach((tab) => tab.start());
  await Promise.all(tabs.map((tab) => tab.getAccount()));
  expect(tabs.map((tab) => tab.intents.read()?.intent.action)).toEqual([
    undefined,
    "left",
    "right",
  ]);
});

it("reports read-only tab writes, preserves the prior action, and still navigates", async () => {
  stubService();
  const tab = memoryStore();
  const storage = persistence(memoryStore(), tab);
  const { session, bridge } = setup({ storage, track: noTrack });
  await session.getAccount();
  session.intents.save(example);
  vi.spyOn(tab, "setItem").mockImplementation(deny);
  vi.spyOn(tab, "removeItem").mockImplementation(deny);
  const changed = { ...example, action: "new" };
  expect(await bridge.invoke("session@1", "savePendingIntent", { intent: changed })).toMatchObject({
    ok: false,
    error: { code: "INTERNAL_ERROR" },
  });
  expect(await bridge.invoke("session@1", "clearPendingIntent", {})).toMatchObject({
    ok: false,
    error: { code: "INTERNAL_ERROR" },
  });
  expect(session.intents.read()?.intent).toEqual(example);
  const go = vi.spyOn(location, "assign").mockImplementation(() => {});
  expect(session.requestSignIn({ intent: changed })).toBe(true);
  expect(go).toHaveBeenCalledOnce();
});

it("drops a guest draft after binding fails on fully read-only tab storage", async () => {
  const service = stubService();
  const tab = memoryStore();
  const storage = persistence(memoryStore(), tab);
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  const session = setup({ storage, track: noTrack }).session;
  await session.getAccount();
  session.intents.save(example);
  const writes = vi.spyOn(tab, "setItem").mockImplementation(deny);
  const deletes = vi.spyOn(tab, "removeItem").mockImplementation(deny);
  service.setAccount(account);
  expect((await session.getAccount(true)).state).toBe("signed-in");
  expect(writes).toHaveBeenCalled();
  expect(deletes).toHaveBeenCalled();
  writes.mockRestore();
  deletes.mockRestore();
  const again = setup({ storage, track: noTrack }).session;
  await again.getAccount();
  expect(again.intents.read()).toBeNull();
});

it.each([false, true])(
  "holds account work until the generation is readable again (peer logout=%s)",
  async (logout) => {
    const service = stubService();
    const local = memoryStore();
    const storage = persistence(local);
    const session = setup({ storage, track: noTrack }).session;
    await session.getAccount();
    session.intents.save(example);
    const fault = vi.spyOn(local, "getItem").mockImplementation(() => {
      throw new DOMException("Unavailable", "SecurityError");
    });
    await session.getAccount(true);
    expect(session.intents.read()).toBeNull();
    expect(storage.get("auth.pending-intent", "session")).toBeTruthy();
    fault.mockRestore();
    if (logout) {
      await setup({ storage: persistence(local), track: noTrack }).session.signOut();
      service.setAccount(account);
    }
    await session.getAccount(true);
    expect(session.intents.read()?.intent ?? null).toEqual(logout ? null : example);
  },
);

it("holds an ambiguous legacy marker until a later logout proves it stale", async () => {
  const service = stubService();
  const local = memoryStore();
  const storage = persistence(local);
  storage.set("auth.logout-sync", "1000");
  storage.set(
    "auth.intent-generation",
    JSON.stringify({ revision: "second", before: "1000", after: "1000" }),
  );
  const raw = JSON.stringify({
    ...example,
    accountId: "user-a",
    logoutAt: 1000,
    savedAt: Date.now(),
  });
  storage.set("auth.pending-intent", raw, "session");
  const reader = setup({ storage, track: noTrack }).session;
  await reader.getAccount();
  expect(reader.intents.read()).toBeNull();
  expect(storage.get("auth.pending-intent", "session")).toBe(raw);
  await setup({ storage: persistence(local), track: noTrack }).session.signOut();
  service.setAccount(account);
  await reader.getAccount(true);
  expect(reader.intents.read()).toBeNull();
  expect(storage.get("auth.pending-intent", "session")).toBeNull();
});

it("keeps an ownerless legacy record on hold across account confirmations", async () => {
  stubService();
  const storage = persistence();
  const raw = JSON.stringify({ ...example, savedAt: Date.now() });
  storage.set("auth.had-session", "1", "session");
  storage.set("auth.pending-intent", raw, "session");
  for (let reload = 0; reload < 2; reload++) {
    const session = setup({ storage, track: noTrack }).session;
    await session.getAccount();
    expect(session.intents.read()).toBeNull();
    expect(storage.get("auth.pending-intent", "session")).toBe(raw);
  }
});

it("holds an older guest copy when both binding and cleanup are denied", async () => {
  stubService();
  const tab = memoryStore();
  const storage = persistence(memoryStore(), tab);
  const raw = JSON.stringify({ ...example, accountId: null, savedAt: Date.now() });
  storage.set("auth.pending-intent", raw, "session");
  const writes = vi.spyOn(tab, "setItem").mockImplementation(deny);
  const deletes = vi.spyOn(tab, "removeItem").mockImplementation(deny);
  await setup({ storage, track: noTrack }).session.getAccount();
  writes.mockRestore();
  deletes.mockRestore();
  const session = setup({ storage, track: noTrack }).session;
  await session.getAccount();
  expect(session.intents.read()).toBeNull();
  expect(storage.get("auth.pending-intent", "session")).toBe(raw);
});

it("holds a legacy record when the logout publisher could not read its previous marker", async () => {
  stubService();
  const local = memoryStore();
  const storage = persistence(local);
  vi.spyOn(Date, "now").mockReturnValue(1000);
  storage.set("auth.logout-sync", "1000");
  const raw = JSON.stringify({ ...example, accountId: "user-a", logoutAt: 1000, savedAt: 1000 });
  storage.set("auth.pending-intent", raw, "session");
  const writer = persistence(local);
  const get = writer.get;
  vi.spyOn(writer, "get").mockImplementation((key, ...args) => {
    if (key === "auth.logout-sync") throw new DOMException("Unavailable", "SecurityError");
    return get(key, ...args);
  });
  sessionSync(writer, () => {}).publish("logout");
  const session = setup({ storage, track: noTrack }).session;
  await session.getAccount();
  expect(session.intents.read()).toBeNull();
  expect(storage.get("auth.pending-intent", "session")).toBe(raw);
});

it("defers a guest claim when shared storage cannot reserve its binding receipt", async () => {
  stubService();
  const local = memoryStore();
  const storage = persistence(local);
  const session = setup({ storage, track: noTrack }).session;
  session.intents.save(example);
  const raw = storage.get("auth.pending-intent", "session");
  const fault = vi.spyOn(local, "setItem").mockImplementation(() => {
    throw new DOMException("Capacity", "QuotaExceededError");
  });
  await session.getAccount();
  expect(storage.get("auth.pending-intent", "session")).toBe(raw);
  fault.mockRestore();
  await session.getAccount(true);
  expect(session.intents.read()?.intent).toEqual(example);
});
