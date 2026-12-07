// @vitest-environment happy-dom
import { observeVisibility } from "./visibility.fixture.ts";
import { expect, it, vi } from "vitest";
import {
  intent,
  persistence,
  setup,
  stubService,
  stubBroadcast,
  example,
  noTrack,
  stubSilentPage,
} from "./session.fixture.ts";

it("binds a guest intent to the first confirmed account across subsequent reloads", async () => {
  const service = stubService();
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  const { session } = setup({ storage, track: noTrack });
  expect((await session.getAccount()).state).toBe("signed-out");
  session.intents.save(example);
  const savedAt = session.intents.read()?.savedAt;

  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  await session.getAccount(true);
  expect(session.intents.read()).toMatchObject({ intent: example, savedAt });
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  const returned = setup({ storage, track: noTrack }).session;
  await returned.getAccount();
  expect(returned.intents.read()).toBeNull();
});

it("keeps guest work when a peer's logout arrives on the signed-out screen", async () => {
  const broadcast = stubBroadcast();
  const service = stubService();
  const storage = persistence();
  service.setAccount(null);
  storage.set("auth.silent-opt-out", "1");
  const { session } = setup({ storage, track: noTrack });
  session.start();
  expect((await session.getAccount()).state).toBe("signed-out");
  session.intents.save(example);
  broadcast({
    type: "logout",
    at: Date.now(),
    revision: "peer",
  });
  await session.getAccount();
  expect(session.intents.read()?.intent).toEqual(example);
});

it("deletes account-owned work when a refresh reaches the signed-out screen", async () => {
  const service = stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  session.intents.save(intent);
  service.setAccount(null);
  expect((await session.getAccount(true)).state).toBe("signed-out");
  expect(session.intents.read()).toBeNull();
  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  await session.getAccount(true);
  expect(session.intents.read()).toBeNull();
});

it("keeps the account during a transient resume failure and holds its draft on expiration", async () => {
  const resume = observeVisibility();
  const service = stubService();
  const { session } = setup({ track: noTrack });
  session.start();
  await session.getAccount();
  session.intents.save(intent);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");

  service.setAccount(undefined);
  resume();
  expect((await session.getAccount()).state).toBe("signed-in");
  expect(session.intents.read()?.intent).toEqual(intent);

  service.setAccount(null);
  resume();
  expect((await session.getAccount()).state).toBe("reauth-required");
  expect(session.snapshot().hasDraft).toBe(true);
});

it.each(["user-a", "user-b"])("holds draft contents until reauthentication as %s", async (id) => {
  const service = stubService();
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  session.intents.save(intent);
  service.setAccount(null);
  storage.set("auth.silent-opt-out", "1");
  await session.reportAuthFailure({ status: 401 });
  expect(session.snapshot().hasDraft).toBe(true);
  expect(session.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
  service.setAccount({ authenticated: true, user: { id } });
  await session.getAccount(true);
  expect(session.intents.read()?.intent ?? null).toEqual(id === "user-a" ? intent : null);
  expect(storage.get("auth.home-draft")).toBe(
    id === "user-a" ? intent.data?.homeDraftSnapshot : null,
  );
});

it("keeps a draft saved during cold reauthentication with its previous account", async () => {
  const service = stubService();
  const storage = persistence();
  await setup({ storage }).session.getAccount();
  service.setAccount(null);
  storage.set("auth.silent-opt-out", "1");
  const { session } = setup({ storage, track: noTrack });
  session.start();
  expect((await session.getAccount()).state).toBe("reauth-required");
  session.intents.save(intent);
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  await session.getAccount(true);
  expect(session.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
});

it("preserves the owner when editing a pre-upgrade draft during reauthentication", async () => {
  const service = stubService();
  const storage = persistence();
  storage.set("auth.had-session", "1", "session");
  storage.set("auth.silent-opt-out", "1");
  storage.set(
    "auth.pending-intent",
    JSON.stringify({
      ...example,
      accountId: "user-a",
      logoutAt: 0,
      savedAt: Date.now(),
    }),
    "session",
  );
  service.setAccount(null);
  const { session } = setup({ storage, track: noTrack });
  session.start();
  expect((await session.getAccount()).state).toBe("reauth-required");
  session.intents.save(intent);
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  await session.getAccount(true);
  expect(session.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
});

it("continues sign-in without sharing a draft when an expired legacy session has no account ID", async () => {
  const service = stubService();
  const storage = persistence();
  storage.set("auth.had-session", "1", "session");
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  vi.spyOn(location, "assign").mockImplementation(() => {});
  const { session } = setup({ storage, track: noTrack });
  session.start();
  expect((await session.getAccount()).state).toBe("reauth-required");
  expect(session.requestSignIn({ intent })).toBe(true);
  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  const returned = setup({ storage, track: noTrack }).session;
  await returned.getAccount();
  expect(returned.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
});

it("Q1 status 503 during silent login keeps its one pending account read", async () => {
  stubSilentPage();
  const service = stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  const recovery = session.reportAuthFailure({ status: 401 });
  const forced = session.getAccount(true);
  expect(await session.reportAuthFailure({ status: 503, code: "auth_unavailable" })).toMatchObject({
    kind: "auth_unavailable",
  });
  expect(document.querySelectorAll("iframe")).toHaveLength(1);
  document.querySelector("iframe")?.dispatchEvent(new Event("load"));
  await recovery;
  expect((await forced).state).toBe("signed-in");
  expect(
    service.request.mock.calls.filter(([url]) => String(url).includes("refresh=true")),
  ).toHaveLength(1);
});

it("Q2 repeated 401 while silent recovery fails retains the first return path", async () => {
  stubSilentPage();
  const service = stubService();
  const { session } = setup({ track: noTrack });
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  await session.getAccount();
  service.setAccount(null);
  const recovery = session.reportAuthFailure({ status: 401, returnTo: "/first#edit" });
  expect(session.reportAuthFailure({ status: 401, returnTo: "/later" })).toBe(recovery);
  document.querySelector("iframe")?.dispatchEvent(new Event("load"));
  await recovery;
  expect(session.snapshot().account.state).toBe("reauth-required");
  expect(session.requestSignIn()).toBe(true);
  expect(
    new URL(String(assign.mock.calls[0]?.[0]), location.origin).searchParams.get("returnTo"),
  ).toBe("/first#edit");
});

it("Q3 a guest draft survives a missed peer logout and binds on the next login", async () => {
  const resume = observeVisibility();
  vi.stubGlobal("BroadcastChannel", undefined);
  const service = stubService();
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  const { session } = setup({ storage, track: noTrack });
  session.start();
  expect((await session.getAccount()).state).toBe("signed-out");
  session.intents.save(example);
  storage.set("auth.logout-sync", String(Date.now()));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  resume();
  await session.getAccount();
  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  await session.getAccount(true);
  expect(session.intents.read()?.intent).toEqual(example);
});

it("Q4 new work after a newer confirmed login and a late older logout is retained", async () => {
  const broadcast = stubBroadcast();
  stubService();
  const { session } = setup({ track: noTrack });
  session.start();
  await session.getAccount();
  const now = Date.now();
  broadcast({ type: "login", at: now, revision: "new-login" });
  expect((await session.getAccount()).user?.id).toBe("user-a");
  broadcast({
    type: "logout",
    at: now - 10,
    revision: "old-logout",
  });
  expect(session.snapshot().account.state).toBe("signed-in");
  session.intents.save(example);
  expect(session.intents.read()?.intent).toEqual(example);
});

it("Q5 failed sign-out preserves a saved action on a fresh page for the same account", async () => {
  const service = stubService();
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  session.intents.save(example);
  const savedAt = session.intents.read()?.savedAt;
  service.request.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  await session.signOut();
  expect(session.snapshot().message).toMatch(/Could not sign out/);
  const next = setup({ storage, track: noTrack }).session;
  await next.getAccount();
  expect(next.intents.read()).toMatchObject({ intent: example, savedAt });
});

it("Q6 successful logout followed by a full reload drops the prior draft hint", async () => {
  stubService();
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  session.intents.save({ ...example, data: { instruction: "resume" } });
  await session.signOut();
  const next = setup({ storage, track: noTrack }).session;
  next.start();
  expect((await next.getAccount()).state).toBe("signed-out");
  expect(next.snapshot().hasDraft).toBe(false);
  expect(next.intents.read()).toBeNull();
});

it("Q7 unicode return paths keep encoded query delimiters across the login URL", () => {
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const { session } = setup({ track: noTrack });
  const path = "/项目/编辑?q=a%26b%3Dc&空=值#草稿";
  expect(session.requestSignIn({ returnTo: path, intent: example })).toBe(true);
  expect(
    new URL(String(assign.mock.calls[0]?.[0]), location.origin).searchParams.get("returnTo"),
  ).toBe(path);
});

it("Q8 cancellation keeps repeated return query fields and fragment for the next login", async () => {
  stubService();
  const original = location.href;
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  try {
    history.replaceState(null, "", "/items?tag=a&auth_cancelled=1&tag=b#top");
    const { session } = setup({ track: noTrack });
    session.start();
    await session.getAccount();
    expect(location.pathname + location.search + location.hash).toBe("/items?tag=a&tag=b#top");
    expect(
      session.requestSignIn({ returnTo: location.pathname + location.search + location.hash }),
    ).toBe(true);
    expect(
      new URL(String(assign.mock.calls[0]?.[0]), location.origin).searchParams.get("returnTo"),
    ).toBe("/items?tag=a&tag=b#top");
  } finally {
    history.replaceState(null, "", original);
  }
});

it("Q9 current-version signed-out refresh then reload keeps newly requested work on return", async () => {
  stubSilentPage();
  const service = stubService();
  vi.spyOn(location, "assign").mockImplementation(() => {});
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  service.setAccount(null);
  expect((await session.getAccount(true)).state).toBe("signed-out");
  const reload = setup({ storage, track: noTrack }).session;
  const attach = vi.spyOn(document.body, "appendChild");
  reload.start();
  expect((await reload.getAccount()).state).toBe("reauth-required");
  expect(attach.mock.calls.some(([node]) => node instanceof HTMLIFrameElement)).toBe(true);
  expect(reload.requestSignIn({ intent: example })).toBe(true);
  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  const returned = setup({ storage, track: noTrack }).session;
  returned.start();
  expect((await returned.getAccount()).user?.id).toBe("user-a");
  expect(returned.intents.read()?.intent).toEqual(example);
});

it("Q10 binding just before expiry preserves the exact original cutoff", async () => {
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  const service = stubService();
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  session.intents.save(example);
  now.mockReturnValue(start + 30 * 60_000 - 1);
  service.setAccount({ authenticated: true, user: { id: "user-a" } });
  await session.getAccount(true);
  expect(session.intents.read()).toMatchObject({ intent: example, savedAt: start });
  now.mockReturnValue(start + 30 * 60_000);
  expect(session.intents.read()).toBeNull();
});
