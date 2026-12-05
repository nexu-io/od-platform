// @vitest-environment happy-dom
import { observeVisibility } from "./visibility.fixture.ts";
import { expect, it, vi } from "vitest";
import { SHELL_LEGACY_KEYS } from "../storage/legacy-preferences.ts";
import { createPersistence, type StorageBackend } from "../storage/persistence.ts";
import {
  memoryStore,
  persistence,
  setup,
  stubService,
  stubBroadcast,
  example,
  noTrack,
  stubSilentPage,
} from "./session.fixture.ts";

it("N1 recovery shares a single frame and one forced read across mixed callers", async () => {
  stubSilentPage();
  const service = stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  const attach = vi.spyOn(document.body, "appendChild");
  const pending = [
    session.reportAuthFailure({ status: 401 }),
    session.getAccount(true),
    session.reportAuthFailure({ status: 401 }),
    session.getAccount(false),
  ];
  const frames = attach.mock.calls
    .map(([node]) => node)
    .filter((node) => node instanceof HTMLIFrameElement);
  expect(frames).toHaveLength(1);
  frames[0]?.dispatchEvent(new Event("load"));
  await Promise.all(pending);
  expect(
    service.request.mock.calls.filter(([url]) => String(url).includes("refresh=true")),
  ).toHaveLength(1);
  expect(frames[0]?.isConnected).toBe(false);
});

it("N2 logout cancels concurrent silent recovery and leaves no attached frame", async () => {
  stubSilentPage();
  stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  const recovery = session.reportAuthFailure({ status: 401 });
  const frame = document.querySelector('iframe[title="OpenDesign session sync"]');
  expect(frame).toBeTruthy();
  await Promise.all([recovery, session.signOut()]);
  expect(frame?.isConnected).toBe(false);
  expect(session.snapshot()).toMatchObject({ busy: false, account: { state: "signed-out" } });
});

it("N3 repeated logout during telemetry wait submits only one logout", async () => {
  const service = stubService();
  const gate = Promise.withResolvers<void>();
  const { session } = setup({ track: () => gate.promise });
  await session.getAccount();
  const pending = [session.signOut(), session.signOut(), session.signOut()];
  expect(session.requestSignIn()).toBe(false);
  gate.resolve();
  await Promise.all(pending);
  expect(
    service.request.mock.calls.filter(([url]) => String(url).endsWith("/logout")),
  ).toHaveLength(1);
});

it("N4 failed logout preserves pending action and retry clears it", async () => {
  const service = stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  session.intents.save(example);
  service.request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await session.signOut();
  expect(session.intents.read()?.intent).toEqual(example);
  expect(session.snapshot().account.state).toBe("signed-in");
  await session.signOut();
  expect(session.intents.read()).toBeNull();
  expect(session.snapshot().message).toBe("");
});

it("N5 explicit return path preserves its query and fragment ahead of intent", () => {
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const { session } = setup({ track: noTrack });
  const target = "/alpha/list?sort=a%2Bb#results";
  expect(session.requestSignIn({ intent: example, returnTo: target })).toBe(true);
  const url = new URL(String(assign.mock.calls[0]?.[0]), location.origin);
  expect(url.searchParams.get("returnTo")).toBe(target);
  expect(url.hash).toBe("");
});

it("N6 intent return path takes precedence over remembered recovery path", async () => {
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const service = stubService();
  service.setAccount(null);
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  const { session } = setup({ storage, track: noTrack });
  await session.reportAuthFailure({ status: 401, returnTo: "/beta/list" });
  expect(session.requestSignIn({ intent: example })).toBe(true);
  expect(
    new URL(String(assign.mock.calls[0]?.[0]), location.origin).searchParams.get("returnTo"),
  ).toBe(example.returnTo);
});

it("N7 peer logout clears pending state before the summary finishes", async () => {
  const broadcast = stubBroadcast();
  const service = stubService();
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  session.start();
  await session.getAccount();
  session.intents.save(example);
  storage.set("auth.login-pending", "1", "session");
  const hold = Promise.withResolvers<Response>();
  service.request.mockImplementationOnce(() => hold.promise);
  broadcast({
    type: "logout",
    at: Date.now(),
    revision: "update-1",
  });
  expect(storage.get("auth.login-pending", "session")).toBeNull();
  expect(session.intents.read()).toBeNull();
  hold.resolve(Response.json({}, { status: 401 }));
  expect((await session.getAccount()).state).toBe("signed-out");
});

it("N10 explicit intent read maps a restricted backend to INTERNAL_ERROR", async () => {
  const tab = memoryStore();
  tab.getItem = () => {
    throw new DOMException("Read unavailable", "SecurityError");
  };
  const { bridge } = setup({ storage: persistence(memoryStore(), tab), track: noTrack });
  expect(await bridge.invoke("session@1", "readPendingIntent", {})).toMatchObject({
    ok: false,
    error: { code: "INTERNAL_ERROR" },
  });
});

it("N11 explicit intent clear maps a quota failure to QUOTA_EXCEEDED", async () => {
  const tab = memoryStore();
  tab.setItem = () => {
    throw new DOMException("Capacity", "QuotaExceededError");
  };
  const { bridge } = setup({ storage: persistence(memoryStore(), tab), track: noTrack });
  expect(await bridge.invoke("session@1", "clearPendingIntent", {})).toMatchObject({
    ok: false,
    error: { code: "QUOTA_EXCEEDED" },
  });
});

it("R1 interactive sign-in cancels an outstanding silent retry", async () => {
  stubSilentPage();
  const service = stubService();
  vi.spyOn(location, "assign").mockImplementation(() => {});
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  const retry = session.reportAuthFailure({ status: 401 });
  const frame = document.querySelector("iframe");
  expect(frame?.isConnected).toBe(true);
  expect(session.requestSignIn({ returnTo: "/review" })).toBe(true);
  await retry;
  expect(frame?.isConnected).toBe(false);
  expect(
    service.request.mock.calls.filter(([url]) => String(url).includes("refresh=true")),
  ).toHaveLength(0);
});

it("R2 unrelated status during recovery keeps the original retry", async () => {
  stubSilentPage();
  stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  const retry = session.reportAuthFailure({ status: 401 });
  expect(await session.reportAuthFailure({ status: 403 })).toEqual({ handled: false });
  expect(session.reportAuthFailure({ status: 401 })).toBe(retry);
  const frames = document.querySelectorAll("iframe");
  expect(frames).toHaveLength(1);
  frames[0]?.dispatchEvent(new Event("load"));
  await retry;
  expect(session.snapshot().account.state).toBe("signed-in");
});

it("R3 duplicate login broadcasts refresh exactly once", async () => {
  const broadcast = stubBroadcast();
  const service = stubService();
  const { session } = setup({ track: noTrack });
  session.start();
  await session.getAccount();
  const notice = { type: "login", at: 61, revision: "once" };
  broadcast(notice);
  broadcast(notice);
  await session.getAccount();
  expect(
    service.request.mock.calls.filter(([url]) => String(url).includes("refresh=true")),
  ).toHaveLength(1);
});

it("R4 peer workspace refresh keeps a same-account pending action", async () => {
  const broadcast = stubBroadcast();
  stubService();
  const { session } = setup({ track: noTrack });
  session.start();
  await session.getAccount();
  session.intents.save(example);
  broadcast({
    type: "workspace",
    at: 71,
    revision: "workspace",
  });
  await session.getAccount();
  expect(session.intents.read()?.intent).toEqual(example);
});

it("R5 logout removes a legacy-only intent with dual write disabled", async () => {
  stubService();
  const local = memoryStore();
  const tab = memoryStore();
  const storage = createPersistence({
    dualWrite: false,
    open: (area) => (area === "local" ? local : tab),
    legacyKeys: new Map([["shell", SHELL_LEGACY_KEYS]]),
  }).shell;
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  tab.setItem(
    "openmotion.auth.pending-draft.v1",
    JSON.stringify({ ...example, savedAt: Date.now() }),
  );
  await session.signOut();
  expect(session.snapshot().account.state).toBe("signed-out");
  expect(tab.getItem("openmotion.auth.pending-draft.v1")).toBeNull();
  expect(session.intents.read()).toBeNull();
});

it("R6 a new guest action after confirmed logout survives the next login", async () => {
  const service = stubService();
  const { session } = setup({ track: noTrack });
  await session.getAccount();
  await session.signOut();
  session.intents.save(example);
  service.setAccount({ authenticated: true, user: { id: "new" } });
  await session.getAccount(true);
  expect(session.intents.read()?.intent).toEqual(example);
});

it("R7 absent return parameters use the current path including repeated query fields", () => {
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const href = "/items?tag=one&tag=two#second";
  const { session } = setup({ href, track: noTrack });
  expect(session.requestSignIn()).toBe(true);
  expect(
    new URL(String(assign.mock.calls[0]?.[0]), location.origin).searchParams.get("returnTo"),
  ).toBe(href);
});

it("R8 failed logout preserves the recovery return path for a login retry", async () => {
  const service = stubService();
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  const { session } = setup({ storage, track: noTrack });
  service.setAccount(null);
  await session.reportAuthFailure({ status: 401, returnTo: "/tasks?mine=1#last" });
  service.request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await session.signOut();
  expect(session.requestSignIn()).toBe(true);
  expect(
    new URL(String(assign.mock.calls[0]?.[0]), location.origin).searchParams.get("returnTo"),
  ).toBe("/tasks?mine=1#last");
});

it("R9 an action created in the signed-out UI survives the sign-in round trip", async () => {
  const service = stubService();
  vi.spyOn(location, "assign").mockImplementation(() => {});
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  service.setAccount(null);
  expect((await session.getAccount(true)).state).toBe("signed-out");
  expect(session.requestSignIn({ intent: example })).toBe(true);
  service.setAccount({ authenticated: true, user: { id: "new" } });
  const returned = setup({ storage, track: noTrack }).session;
  returned.start();
  expect((await returned.getAccount()).user?.id).toBe("new");
  expect(returned.intents.read()?.intent).toEqual(example);
});

it("R10 reload after expiry still signals a resumable draft during reauthentication", async () => {
  const service = stubService();
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  await session.getAccount();
  session.intents.save({ ...example, data: { instruction: "resume" } });
  storage.set("auth.silent-opt-out", "1");
  service.setAccount(null);
  const reloaded = setup({ storage, track: noTrack }).session;
  reloaded.start();
  expect((await reloaded.getAccount()).state).toBe("reauth-required");
  expect(reloaded.snapshot().hasDraft).toBe(true);
});

it("N8 visibility catch-up clears pending login after logout followed by login", async () => {
  const resume = observeVisibility();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  stubService();
  const storage = persistence();
  const { session } = setup({ storage, track: noTrack });
  session.start();
  await session.getAccount();
  session.intents.save(example);
  storage.set("auth.logout-sync", "101");
  storage.set("auth.sync", JSON.stringify({ type: "login", at: 102, revision: "update-2" }));
  resume();
  expect((await session.getAccount()).state).toBe("signed-in");
  expect(session.intents.read() === null).toBe(true);
});

it("N9 confirmed logout clears a pending action at storage capacity", async () => {
  stubService();
  const entries = new Map<string, string>();
  let budget = Infinity;
  function size() {
    return Array.from(entries).reduce((total, [k, v]) => total + k.length + v.length, 0);
  }
  const tab: StorageBackend = {
    getItem: (key) => entries.get(key) ?? null,
    setItem(key, value) {
      const old = entries.get(key);
      const growth = old === undefined ? key.length + value.length : value.length - old.length;
      if (size() + growth > budget) throw new DOMException("Capacity", "QuotaExceededError");
      entries.set(key, value);
    },
    removeItem(key) {
      entries.delete(key);
    },
  };
  const { session } = setup({ storage: persistence(memoryStore(), tab), track: noTrack });
  await session.getAccount();
  session.intents.save(example);
  budget = size();
  await session.signOut();
  expect(session.snapshot().account.state).toBe("signed-out");
  expect(session.intents.read() === null).toBe(true);
});
