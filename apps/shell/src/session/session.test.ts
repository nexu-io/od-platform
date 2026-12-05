// @vitest-environment happy-dom
import { createHostBridge, storageKey, type PendingIntent } from "@opendesignai/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { chromeProvider } from "../bridge/chrome.ts";
import { SHELL_LEGACY_KEYS } from "../storage/legacy-preferences.ts";
import { createPersistence, type StorageBackend } from "../storage/persistence.ts";
import { createTracking } from "../tracking/tracking.ts";
import { sessionProvider } from "./provider.ts";
import { createSession } from "./session.ts";

const product = "/product-service";
const auth = "/browser-auth";
const home = "/alpha/explore";
const intent: PendingIntent = {
  action: "create_project",
  returnTo: home,
  data: { prompt: "Previous user's prompt", homeDraftSnapshot: '{"prompt":"Previous draft"}' },
};

function memoryStore(): StorageBackend {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
  };
}

function persistence(local = memoryStore(), tab = memoryStore()) {
  return createPersistence({
    open: (area) => (area === "local" ? local : tab),
    legacyKeys: new Map([["shell", SHELL_LEGACY_KEYS]]),
  }).shell;
}

function setup({
  storage = persistence(),
  href = home,
  track,
}: {
  storage?: ReturnType<typeof persistence>;
  href?: string;
  track?: Parameters<typeof createSession>[0]["track"];
} = {}) {
  const tracking = createTracking(product, storage);
  const session = createSession({
    product,
    auth,
    pricing: undefined,
    locale: "en",
    storage,
    tracking,
    trackingProduct: () => "fixture",
    track: track ?? ((event) => tracking.track("fixture", event)),
    href: () => href,
    accountChanged() {},
  });
  const { bridge } = createHostBridge({
    info: { hostKind: "test", shellVersion: "0.0.0", specVersion: "1", product: "fixture" },
    providers: [
      sessionProvider(session),
      chromeProvider({
        navigate() {},
        back() {},
        setTitle() {},
        setLeaveGuard() {},
        requestSignIn: session.requestSignIn,
      }),
    ],
  });
  return { bridge, session, tracking };
}

function stubService() {
  type Account = {
    authenticated: true;
    user: { id: string; appUserId?: string };
    authMode?: string;
    upgradeHandoffEnabled?: boolean;
  };
  let account: Account | null = { authenticated: true, user: { id: "user-a", appUserId: "app-a" } };
  const batches: unknown[] = [];
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname === `${product}/account/summary`)
      return account ? Response.json(account) : Response.json({}, { status: 401 });
    if (url.pathname === `${auth}/logout` && init?.method === "POST") {
      account = null;
      return Response.json({ ok: true });
    }
    if (url.pathname === `${product}/tracking`) {
      if (typeof init?.body === "string") {
        batches.push(JSON.parse(init.body));
        return Response.json({ accepted: true });
      }
      return Response.json({ enabled: true, posthogEnabled: true, allowlistEnabled: false });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  return {
    batches,
    request,
    setAccount(value: Account | null) {
      account = value;
    },
  };
}

function stubBroadcast() {
  const channels = new Set<EventTarget>();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      private target = new EventTarget();
      constructor() {
        channels.add(this.target);
      }
      addEventListener = this.target.addEventListener.bind(this.target);
      postMessage(data: unknown) {
        for (const peer of channels)
          if (peer !== this.target) peer.dispatchEvent(new MessageEvent("message", { data }));
      }
    },
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("C2 clears the previous account's summary fields on sign-out", async () => {
  const service = stubService();
  service.setAccount({
    authenticated: true,
    user: { id: "user-a", appUserId: "app-a" },
    authMode: "dev",
    upgradeHandoffEnabled: false,
  });
  const { session } = setup();
  await session.getAccount();
  expect(session.snapshot()).toMatchObject({
    appUserId: "app-a",
    dev: true,
    upgradeHandoff: false,
  });

  await session.signOut();

  const { account, appUserId, dev, upgradeHandoff } = session.snapshot();
  expect(account.state).toBe("signed-out");
  expect({ appUserId, dev, upgradeHandoff }).toEqual({
    appUserId: undefined,
    dev: undefined,
    upgradeHandoff: undefined,
  });
});

it("C2b loads a second account without inheriting the first account's appUserId", async () => {
  const service = stubService();
  const { session } = setup();
  await session.getAccount();
  expect(session.snapshot().appUserId).toBe("app-a");
  await session.signOut();

  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  await session.getAccount(true);

  expect(session.snapshot().account.user?.id).toBe("user-b");
  expect(session.snapshot().appUserId).toBeUndefined();
});

it("C3 clears the pending intent before a second account can read or restore it", async () => {
  const service = stubService();
  const storage = persistence();
  const { session } = setup({ storage });
  await session.getAccount();
  session.intents.save(intent);

  await session.signOut();
  expect.soft(session.intents.read()).toBeNull();

  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  await session.getAccount(true);
  expect(storage.get("auth.home-draft")).toBeNull();
});

it("D2 clears tab-local login state on peer sign-out and adopts the rotated device ID", async () => {
  stubBroadcast();
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const service = stubService();
  const local = memoryStore();
  const storage = persistence(local);
  const a = setup({ storage: persistence(local) });
  const b = setup({ storage, href: "/beta/home" });
  a.session.start();
  b.session.start();
  await Promise.all([a.session.getAccount(), b.session.getAccount()]);
  const oldDevice = a.tracking.getDeviceId();
  expect(b.tracking.getDeviceId()).toBe(oldDevice);

  storage.set("auth.silent-opt-out", "1");
  storage.set("auth.login-pending", "1", "session");
  b.session.intents.save(intent);
  service.setAccount(null);
  await b.session.reportAuthFailure({ status: 401, returnTo: "/alpha/private-project" });
  expect(b.session.snapshot()).toMatchObject({
    account: { state: "reauth-required" },
    hasDraft: true,
  });

  await a.session.signOut();
  await b.session.getAccount();

  expect(a.tracking.getDeviceId()).not.toBe(oldDevice);
  expect(b.tracking.getDeviceId()).toBe(a.tracking.getDeviceId());
  expect(b.session.snapshot().account.state).toBe("signed-out");
  expect.soft(b.session.snapshot().hasDraft).toBe(false);
  expect.soft(storage.get("auth.login-pending", "session")).toBeNull();
  expect.soft(b.session.intents.read()).toBeNull();
  expect(b.session.requestSignIn()).toBe(true);
  expect(assign).toHaveBeenCalledWith(expect.stringContaining("returnTo=%2Fbeta%2Fhome"));
});

it("N8 discards the previous session's intent when visibility sync finds a newer login", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const listen = vi.spyOn(document, "addEventListener");
  stubService();
  const tab = memoryStore();
  const storage = persistence(memoryStore(), tab);
  const { session } = setup({ storage, track: async () => {} });
  session.start();
  await session.getAccount();
  session.intents.save(intent);

  storage.set("auth.logout-sync", "101");
  storage.set("auth.sync", JSON.stringify({ type: "login", at: 102, revision: "peer-login" }));
  const onVisibility = listen.mock.calls.find(([type]) => type === "visibilitychange")?.[1];
  if (typeof onVisibility !== "function") throw new Error("Missing visibility listener");
  visibility.mockReturnValue("visible");
  onVisibility(new Event("visibilitychange"));

  expect(await session.getAccount()).toMatchObject({ state: "signed-in", user: { id: "user-a" } });
  expect.soft(tab.getItem(storageKey("shell", "auth.pending-intent"))).toBeNull();
  expect.soft(tab.getItem("openmotion.auth.pending-draft.v1")).toBeNull();
  expect.soft(storage.get("auth.home-draft")).toBeNull();
  expect(session.intents.read()).toBeNull();
});

it("N9 confirmed sign-out removes both intent copies from a full tab store", async () => {
  stubService();
  const entries = new Map<string, string>();
  let capacity = Infinity;
  const size = () =>
    [...entries].reduce((total, [key, value]) => total + key.length + value.length, 0);
  const tab: StorageBackend = {
    getItem: (key) => entries.get(key) ?? null,
    setItem(key, value) {
      const previous = entries.get(key);
      const growth =
        previous === undefined ? key.length + value.length : value.length - previous.length;
      if (size() + growth > capacity)
        throw new DOMException("Tab storage is full", "QuotaExceededError");
      entries.set(key, value);
    },
    removeItem: (key) => entries.delete(key),
  };
  const { session } = setup({ storage: persistence(memoryStore(), tab), track: async () => {} });
  await session.getAccount();
  session.intents.save(intent);
  capacity = size();

  await session.signOut();

  expect(session.snapshot().account.state).toBe("signed-out");
  expect.soft(tab.getItem(storageKey("shell", "auth.pending-intent"))).toBeNull();
  expect.soft(tab.getItem("openmotion.auth.pending-draft.v1")).toBeNull();
  expect(session.intents.read()).toBeNull();
});

it("discards an intent owned by a different account before restoring its draft", async () => {
  const service = stubService();
  const storage = persistence();
  const { session } = setup({ storage });
  await session.getAccount();
  session.intents.save(intent);

  service.setAccount({ authenticated: true, user: { id: "user-b" } });
  expect(await session.getAccount(true)).toMatchObject({ user: { id: "user-b" } });

  expect.soft(storage.get("auth.home-draft")).toBeNull();
  expect(session.intents.read()).toBeNull();
});

it("C4 sends the sign-out event with the old device ID before rotating it", async () => {
  vi.useFakeTimers();
  const service = stubService();
  const { session, tracking } = setup();
  await session.getAccount();
  await tracking.track("fixture", { event: "session_start" });
  await tracking.flush();
  service.batches.length = 0;
  const oldDevice = tracking.getDeviceId();

  await session.signOut();
  expect(service.batches).toContainEqual({
    device_id: oldDevice,
    events: [
      expect.objectContaining({
        event: "ui_click",
        properties: { page_name: "settings", area: "account", element: "sign_out" },
      }),
    ],
  });
  expect(tracking.getDeviceId()).not.toBe(oldDevice);
});

it.each(["rejects", "stalls"])("still signs out when tracking %s", async (failure) => {
  vi.useFakeTimers();
  const service = stubService();
  const track = async () => {
    if (failure === "rejects") throw new Error("Tracking unavailable");
    await new Promise(() => {});
  };
  const { session } = setup({ track });
  await session.getAccount();

  const logout = session.signOut();
  await vi.advanceTimersByTimeAsync(2_000);
  await logout;

  expect(service.request).toHaveBeenCalledWith(
    `${auth}/logout`,
    expect.objectContaining({ method: "POST" }),
  );
  expect(session.snapshot().account.state).toBe("signed-out");
});

function failingStorage(name: "QuotaExceededError" | "SecurityError") {
  const tab = memoryStore();
  tab.setItem = () => {
    throw new DOMException("Cannot write to tab storage", name);
  };
  return persistence(memoryStore(), tab);
}

it("E3 reports tab storage quota errors from savePendingIntent", async () => {
  stubService();
  const { bridge } = setup({ storage: failingStorage("QuotaExceededError") });

  await expect(bridge.invoke("session@1", "savePendingIntent", { intent })).resolves.toMatchObject({
    ok: false,
    error: { code: "QUOTA_EXCEEDED" },
  });
});

it.each(["QuotaExceededError", "SecurityError"] as const)(
  "E3b still starts sign-in with an intent when saving it throws %s",
  async (name) => {
    stubService();
    const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
    const { bridge } = setup({ storage: failingStorage(name), track: async () => {} });

    await expect(bridge.invoke("chrome@1", "requestSignIn", { intent })).resolves.toEqual({
      ok: true,
      data: { started: true },
    });
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`${auth}/login?returnTo=%2Falpha%2Fexplore`),
    );
  },
);
