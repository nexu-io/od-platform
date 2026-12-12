// @vitest-environment happy-dom
import { type SessionAccount } from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { createTracking } from "../tracking/tracking.ts";
import { createSession } from "./session.ts";
import {
  createMemoryStorage,
  jsonResponse,
  signedInPayload,
  stubLocation,
  autoLoadIframes,
} from "./session-browser.fixture.ts";
import { memoryStore, noTrack, persistence, setup, stubService } from "./session.fixture.ts";

it("A1: 10 concurrent 401s + concurrent getAccount calls trigger only 1 silent login and 1 refresh", async () => {
  stubLocation();
  let signedIn = true;
  let summaryCalls = 0;
  let refreshCalls = 0;
  const iframes = autoLoadIframes(() => {
    signedIn = true;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary")) {
        summaryCalls += 1;
        if (url.includes("refresh=true")) refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return signedIn ? jsonResponse(200, signedInPayload()) : jsonResponse(401, {});
      }
      return jsonResponse(404, {});
    }),
  );

  const { storage } = createMemoryStorage();
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: "https://open-design.ai/pricing",
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });

  await session.getAccount();
  signedIn = false;
  summaryCalls = 0;
  refreshCalls = 0;

  const results = await Promise.all([
    ...Array.from({ length: 10 }, () =>
      session.reportAuthFailure({ status: 401, code: "auth_required" }),
    ),
    session.getAccount(false),
    session.getAccount(true),
  ]);

  for (const outcome of results.slice(0, 10)) {
    expect(outcome).toEqual({ handled: true, kind: "auth_required", sessionExpired: true });
  }
  expect(results[10]).toMatchObject({ state: "signed-in" });
  expect(results[11]).toMatchObject({ state: "signed-in" });
  expect(iframes).toHaveLength(1);
  expect(iframes[0]).toContain("prompt=none");
  expect(summaryCalls).toBe(1);
  expect(refreshCalls).toBe(1);
});

it("A2: failed silent login falls back to reauth-required with draft awareness and stops looping", async () => {
  stubLocation();
  let account: ReturnType<typeof signedInPayload> | null = signedInPayload();
  const iframes = autoLoadIframes();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/account/summary")) {
        return account ? jsonResponse(200, account) : jsonResponse(401, { guestMode: true });
      }
      return jsonResponse(404, {});
    }),
  );

  const { storage } = createMemoryStorage();
  const previousDevice = "device-before-expiry";
  storage.set("device-id", previousDevice);
  const events: SessionAccount[] = [];
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged: (a) => events.push(a),
  });

  await session.getAccount();
  session.intents.save({
    action: "create_project",
    returnTo: "/alpha/explore",
    data: { instruction: "keep my prompt" },
  });
  account = null;

  const first = await session.reportAuthFailure({ status: 401, code: "auth_required" });
  expect(first).toEqual({ handled: true, kind: "auth_required", sessionExpired: true });
  expect(session.snapshot().account).toEqual({ state: "reauth-required", guestMode: true });
  expect(session.snapshot().hasDraft).toBe(true);
  expect(iframes).toHaveLength(1);
  const reauthDevice = storage.get("device-id");
  expect(reauthDevice).toEqual(expect.any(String));
  expect(reauthDevice).not.toBe(previousDevice);

  const second = await session.reportAuthFailure({ status: 401, code: "auth_required" });
  expect(second).toEqual({ handled: true, kind: "auth_required", sessionExpired: true });
  expect(iframes).toHaveLength(1);
  expect(events.map((e) => e.state)).toEqual(["signed-in", "reauth-required"]);
  expect(storage.get("device-id")).toBe(reauthDevice);

  account = signedInPayload({ user: { id: "user-2", appUserId: "app-user-2" } });
  await expect(session.getAccount(true)).resolves.toMatchObject({
    state: "signed-in",
    user: { id: "user-2" },
  });
  expect(storage.get("device-id")).toBe(reauthDevice);
});

it("isolates a reported expiry in a fresh tab and preserves the new device across reload", async () => {
  stubLocation();
  autoLoadIframes();
  const service = stubService();
  const local = memoryStore();
  const tab = memoryStore();
  const first = setup({ storage: persistence(local) });
  await first.session.getAccount();
  const previousDevice = first.tracking.getDeviceId();

  service.setAccount(null);
  const fresh = setup({ storage: persistence(local, tab) });
  await expect(
    fresh.session.reportAuthFailure({ status: 401, code: "session_expired" }),
  ).resolves.toMatchObject({ sessionExpired: true });
  expect(fresh.session.snapshot().account.state).toBe("reauth-required");
  const reauthDevice = fresh.tracking.getDeviceId();
  expect(reauthDevice).not.toBe(previousDevice);

  const reloaded = setup({ storage: persistence(local, tab) });
  reloaded.session.start();
  await expect(reloaded.session.getAccount()).resolves.toMatchObject({ state: "reauth-required" });
  expect(reloaded.tracking.getDeviceId()).toBe(reauthDevice);

  service.setAccount({ authenticated: true, user: { id: "user-b", appUserId: "app-b" } });
  await expect(reloaded.session.getAccount(true)).resolves.toMatchObject({
    state: "signed-in",
    user: { id: "user-b" },
  });
  expect(reloaded.tracking.getDeviceId()).toBe(reauthDevice);

  service.setAccount(null);
  await expect(reloaded.session.reportAuthFailure({ status: 401 })).resolves.toMatchObject({
    sessionExpired: true,
  });
  expect(reloaded.tracking.getDeviceId()).not.toBe(reauthDevice);
});

it.each([
  ["success", "signed-in", 1],
  ["failure", "reauth-required", 1],
  ["logout", "signed-out", 0],
  ["generation changed before iframe", "reauth-required", 1],
  ["generation changed during iframe", "reauth-required", 1],
  ["generation changed during refresh", "reauth-required", 2],
] as const)(
  "A3: 401 during initial silent login shares one iframe (%s)",
  async (scenario, result, refreshes) => {
    stubLocation();
    const pendingIframes: HTMLIFrameElement[] = [];
    const originalAppendChild = document.body.appendChild.bind(document.body);
    vi.spyOn(document.body, "appendChild").mockImplementation(((node: Node) => {
      if (node instanceof HTMLIFrameElement) {
        pendingIframes.push(node);
        return node;
      }
      return originalAppendChild(node);
    }) as typeof document.body.appendChild);
    const service = stubService();
    service.setAccount(null);
    const storage = persistence();
    const { session } = setup({ storage, track: noTrack });
    const rotate = () => storage.set("auth.logout-sync", "1000");
    const bootLoad = session.getAccount();
    if (scenario === "generation changed before iframe") rotate();
    await vi.waitFor(() => expect(pendingIframes).toHaveLength(1));

    const recovery = session.reportAuthFailure({ status: 401 });
    expect(session.reportAuthFailure({ status: 401 })).toBe(recovery);
    const forced = session.getAccount(true);
    if (result === "signed-in") service.setAccount({ authenticated: true, user: { id: "user-a" } });
    if (scenario === "logout") await session.signOut();
    if (scenario === "generation changed during iframe") rotate();
    if (scenario === "generation changed during refresh") {
      service.request.mockImplementationOnce(async () => {
        rotate();
        return Response.json(signedInPayload());
      });
    }
    for (const frame of pendingIframes) frame.dispatchEvent(new Event("load"));
    const [account, outcome, refreshed] = await Promise.all([bootLoad, recovery, forced]);

    expect(pendingIframes).toHaveLength(1);
    expect(outcome).toEqual({ handled: true, kind: "auth_required", sessionExpired: false });
    expect(
      service.request.mock.calls.filter(([url]) => String(url).includes("refresh=true")),
    ).toHaveLength(refreshes);
    expect(session.snapshot().account.state).toBe(result);
    expect(refreshed).toEqual(account);
    expect(account.state).toBe(scenario === "logout" ? "unavailable" : result);
  },
);

it("A4: silent opt-out skips iframe; 503 auth_unavailable handled; 403 and bare 503 unhandled", async () => {
  stubLocation();
  const iframes = autoLoadIframes();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse(401, {})),
  );

  const { storage } = createMemoryStorage();
  storage.set("auth.silent-opt-out", "1");
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });

  expect(await session.reportAuthFailure({ status: 403 })).toEqual({ handled: false });
  expect(await session.reportAuthFailure({ status: 503 })).toEqual({ handled: false });
  expect(await session.reportAuthFailure({ status: 503, code: "AUTH_UNAVAILABLE" })).toEqual({
    handled: true,
    kind: "auth_unavailable",
  });
  expect(session.snapshot().message).toBe("Sign-in is temporarily unavailable.");

  const outcome = await session.reportAuthFailure({ status: 401 });
  expect(outcome).toEqual({ handled: true, kind: "auth_required", sessionExpired: false });
  expect(iframes).toHaveLength(0);
  expect(session.snapshot().account.state).toBe("reauth-required");
});

it("A5 [M2]: 401 arriving while workspace switch is busy (observes current drop behavior)", async () => {
  stubLocation();
  let releaseSwitch!: () => void;
  const switchStarted = new Promise<void>((r) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/account/summary")) return jsonResponse(200, signedInPayload());
        if (url.includes("/account/workspaces/switch")) {
          r();
          await new Promise<void>((res) => {
            releaseSwitch = res;
          });
          return jsonResponse(500, {});
        }
        return jsonResponse(404, {});
      }),
    );
  });
  const iframes = autoLoadIframes();
  const { storage } = createMemoryStorage();
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });

  await session.getAccount();
  const switching = session.switchWorkspace("studio");
  await switchStarted;
  const outcome = await session.reportAuthFailure({ status: 401, code: "session_expired" });
  releaseSwitch();
  await switching;

  expect(outcome).toEqual({ handled: true, kind: "auth_required", sessionExpired: true });
  expect(iframes).toHaveLength(0);
  expect(session.snapshot().account.state).toBe("signed-in");
});
