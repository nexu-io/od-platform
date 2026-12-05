// @vitest-environment happy-dom
import { storageKey, type SessionAccount } from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { createTracking } from "../tracking/tracking.ts";
import { createSession } from "./session.ts";
import {
  createMemoryStorage,
  jsonResponse,
  signedInPayload,
  stubLocation,
} from "./session-browser.fixture.ts";

it("C1: confirmed logout cleans storage, rotates device id, calls disableAutoSelect; failed logout keeps state", async () => {
  stubLocation();
  let logoutOk = false;
  const disableAutoSelect = vi.fn<() => void>();
  (window as Window & { google?: unknown }).google = {
    accounts: { id: { initialize() {}, prompt() {}, disableAutoSelect } },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary")) return jsonResponse(200, signedInPayload());
      if (url.includes("/auth/logout")) return jsonResponse(logoutOk ? 200 : 500, {});
      return jsonResponse(404, {});
    }),
  );

  const { stores, storage } = createMemoryStorage({ dualWrite: true });
  const tracking = createTracking("/product-service", storage);
  const events: SessionAccount[] = [];
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking,
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged: (a) => events.push(a),
  });

  await session.getAccount();
  const oldDevice = tracking.getDeviceId();
  await session.signOut();
  expect(session.snapshot().account.state).toBe("signed-in");
  expect(tracking.getDeviceId()).toBe(oldDevice);
  expect(disableAutoSelect).not.toHaveBeenCalled();

  logoutOk = true;
  await session.signOut();
  expect(session.snapshot().account.state).toBe("signed-out");
  expect(stores.session.has(storageKey("shell", "auth.had-session"))).toBe(false);
  expect(stores.local.get(storageKey("shell", "auth.silent-opt-out"))).toBe("1");
  expect(stores.session.get(storageKey("shell", "auth.one-tap-suppress-once"))).toBe("1");
  expect(tracking.getDeviceId()).not.toBe(oldDevice);
  expect(disableAutoSelect).toHaveBeenCalledTimes(1);
  expect(events.map((e) => e.state)).toEqual(["signed-in", "signed-out"]);
});

it("C2 [B1]: logout clears stale view.appUserId / view.dev / view.upgradeHandoff", async () => {
  stubLocation();
  let mode: "userA" | "out" | "userB" = "userA";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary")) {
        if (mode === "userA") {
          return jsonResponse(
            200,
            signedInPayload({
              authMode: "dev",
              upgradeHandoffEnabled: false,
              user: { id: "uA", appUserId: "app-A", displayName: "Alice" },
            }),
          );
        }
        if (mode === "out") return jsonResponse(401, {});
        return jsonResponse(200, signedInPayload({ user: { id: "uB", displayName: "Bob" } }));
      }
      if (url.includes("/auth/logout")) {
        mode = "out";
        return jsonResponse(200, { ok: true });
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
  await session.signOut();
  expect(session.snapshot().appUserId).toBeUndefined();
  expect(session.snapshot().dev).toBeUndefined();
  expect(session.snapshot().upgradeHandoff).toBeUndefined();

  mode = "userB";
  await session.getAccount(true);
  expect(session.snapshot().appUserId).toBeUndefined();
});

it("C2b [B1]: User B without appUserId does not inherit User A appUserId after logout", async () => {
  stubLocation();
  let phase: "userA" | "out" | "userB" = "userA";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary")) {
        if (phase === "userA")
          return jsonResponse(
            200,
            signedInPayload({ user: { id: "uA", appUserId: "app-user-A", displayName: "Alice" } }),
          );
        if (phase === "out") return jsonResponse(401, {});
        return jsonResponse(200, signedInPayload({ user: { id: "uB", displayName: "Bob" } }));
      }
      if (url.includes("/auth/logout")) {
        phase = "out";
        return jsonResponse(200, { ok: true });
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
  await session.signOut();
  phase = "userB";
  await session.getAccount(true);
  expect(session.snapshot().account.user?.id).toBe("uB");
  expect(session.snapshot().appUserId).toBeUndefined();
});

it("C3 [I1]: logout clears pending intent so next user cannot read or restore previous user's draft", async () => {
  stubLocation();
  let signedIn = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary"))
        return signedIn ? jsonResponse(200, signedInPayload()) : jsonResponse(401, {});
      if (url.includes("/auth/logout")) {
        signedIn = false;
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(404, {});
    }),
  );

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
  session.intents.save({
    action: "create_project",
    returnTo: "/alpha/explore",
    data: { prompt: "User A private prompt", homeDraftSnapshot: '{"prompt":"User A secret"}' },
  });

  await session.signOut();
  expect(session.intents.read()).toBeNull();
});

it("C4 [I2]: signOut ui_click telemetry is delivered instead of wiped by tracking.setIdentity(logout)", async () => {
  vi.useFakeTimers();
  stubLocation();
  const sentBatches: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/account/summary")) return jsonResponse(200, signedInPayload());
      if (url.includes("/auth/logout")) return jsonResponse(200, { ok: true });
      if (url.includes("/tracking") && (!init?.method || init.method === "GET")) {
        return jsonResponse(200, { enabled: true, posthogEnabled: true, allowlistEnabled: false });
      }
      if (url.includes("/tracking") && init?.method === "POST") {
        sentBatches.push(JSON.parse(String(init.body)));
        return jsonResponse(200, { accepted: true });
      }
      return jsonResponse(404, {});
    }),
  );

  const { storage } = createMemoryStorage();
  const tracking = createTracking("/product-service", storage);
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking,
    trackingProduct: () => "openmotion",
    track: (e) => tracking.track("openmotion", e),
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });

  await session.getAccount();
  await tracking.track("openmotion", { event: "session_start", properties: {} });
  await tracking.flush();
  sentBatches.length = 0;

  await session.signOut();
  await vi.advanceTimersByTimeAsync(2000);
  await tracking.flush();

  const events = sentBatches.flatMap(
    (b) =>
      (b as { events: { event: string; properties?: Record<string, unknown> }[] }).events ?? [],
  );
  expect(events.some((e) => e.event === "ui_click" && e.properties?.element === "sign_out")).toBe(
    true,
  );
});
