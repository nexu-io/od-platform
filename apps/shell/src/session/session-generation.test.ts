// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import {
  example,
  intent,
  memoryStore,
  noTrack,
  persistence,
  setup,
  stubService,
} from "./session.fixture.ts";

it("revokes each session when two confirmed logouts share the same clock reading", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const service = stubService();
  const local = memoryStore();
  const storage = persistence(local);
  const tab = setup({ storage, track: noTrack }).session;
  const peer = setup({ storage: persistence(local), track: noTrack }).session;

  for (let logout = 0; logout < 2; logout++) {
    service.setAccount({ authenticated: true, user: { id: "user-a" } });
    await Promise.all([tab.getAccount(true), peer.getAccount(true)]);
    tab.intents.save(example);
    expect(tab.intents.read()?.intent).toEqual(example);
    await peer.signOut();
    expect(tab.intents.read()).toBeNull();
    expect(() => tab.intents.save(intent)).toThrow(/account must be confirmed/);
  }
});

it("requires another confirmation if the generation changes during an account read", async () => {
  const service = stubService();
  const local = memoryStore();
  const storage = persistence(local);
  const tab = setup({ storage, track: noTrack }).session;
  const peer = setup({ storage: persistence(local), track: noTrack }).session;
  await tab.getAccount();
  tab.intents.save(intent);
  const hold = Promise.withResolvers<Response>();
  service.request.mockReturnValueOnce(hold.promise);
  const loading = tab.getAccount(true);
  await peer.signOut();
  const user = { authenticated: true as const, user: { id: "user-a" } };
  service.setAccount(user);
  hold.resolve(Response.json(user));
  await loading;
  expect(tab.intents.read()).toBeNull();
  expect(() => tab.intents.save(example)).toThrow(/account must be confirmed/);
  await tab.getAccount(true);
  tab.intents.save(example);
  expect(tab.intents.read()?.intent).toEqual(example);
});

it("discards both guest copies when binding runs out of tab storage", async () => {
  const service = stubService();
  const tab = memoryStore();
  const storage = persistence(memoryStore(), tab);
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  const session = setup({ storage }).session;
  await session.getAccount();
  session.intents.save(intent);
  const write = vi.spyOn(tab, "setItem").mockImplementation(() => {
    throw new DOMException("Capacity", "QuotaExceededError");
  });
  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  await session.getAccount(true);
  write.mockRestore();
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  const returning = setup({ storage }).session;
  await returning.getAccount();
  expect(returning.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
  expect(tab.getItem("openmotion.auth.pending-draft.v1")).toBeNull();
});

it("binds each guest tab's own work when both tabs reload together", async () => {
  const service = stubService();
  const local = memoryStore();
  const tabs = [persistence(local), persistence(local)];
  const actions = [example, intent];
  const [first, second] = tabs.map((storage) => setup({ storage }).session);
  first?.intents.save(example);
  second?.intents.save(intent);
  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  const returned = tabs.map((storage) => setup({ storage }).session);
  await Promise.all(returned.map((tab) => tab.getAccount()));
  expect(returned.map((tab) => tab.intents.read()?.intent)).toEqual(actions);
});

it("cleans a legacy-only draft if migration cannot write during sign-in", async () => {
  const service = stubService();
  const tab = memoryStore();
  const storage = persistence(memoryStore(), tab);
  tab.setItem(
    "openmotion.auth.pending-draft.v1",
    JSON.stringify({ ...intent, savedAt: Date.now() }),
  );
  const write = vi.spyOn(tab, "setItem").mockImplementation(() => {
    throw new DOMException("Capacity", "QuotaExceededError");
  });
  await setup({ storage }).session.getAccount();
  write.mockRestore();
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  const next = setup({ storage }).session;
  await next.getAccount();
  expect(next.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
});

it("holds a guest draft when logout races the account confirmation that would bind it", async () => {
  const service = stubService();
  const local = memoryStore();
  const storage = persistence(local);
  const tab = setup({ storage, track: noTrack }).session;
  tab.intents.save(intent);
  const hold = Promise.withResolvers<Response>();
  service.request.mockReturnValueOnce(hold.promise);
  const reading = tab.getAccount();
  await setup({ storage: persistence(local), track: noTrack }).session.signOut();
  hold.resolve(Response.json({ authenticated: true, user: { id: "user-a" } }));
  await reading;
  expect(storage.get("auth.home-draft")).toBeNull();
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  await tab.getAccount(true);
  expect(tab.intents.read()?.intent).toEqual(intent);
});
