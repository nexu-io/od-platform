// @vitest-environment happy-dom
import { createHostBridge, storageKey, type TrackEvent } from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { createShell } from "../shell.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import { chromeProvider } from "../bridge/chrome.ts";
import { createTracking } from "../tracking/tracking.ts";
import { sessionApi } from "./api.ts";
import { pendingIntents } from "./intents.ts";
import { campaignPricingHref } from "./pricing.ts";
import { sessionProvider } from "./provider.ts";
import { createSession } from "./session.ts";
import {
  createMemoryStorage,
  jsonResponse,
  signedInPayload,
  stubLocation,
  autoLoadIframes,
} from "./session-browser.fixture.ts";

it.each([
  [true, "/game/app/play?level=2", false],
  [false, "/game/app/play", false],
  [true, "/game/old-id#play", true],
  [false, "/game/old-id", true],
  [true, "/?utm_source=fixture", false],
  [true, "/?project=previous", true],
  [false, "/", true],
] as const)("resolves draft ownership with Game enabled=%s at %s", (game, returnTo, legacy) => {
  const { session, storage } = createShell({
    registry: {
      products: game ? [{ name: "motion" }, { name: "game" }] : [{ name: "motion" }],
      home: game ? "/game/app" : "/motion/explore",
    },
    loaders: [],
    history: {} as HistoryCoordinator,
    ask: () => true,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
    storage: { dualWrite: false },
  });
  const data = { homeDraftSnapshot: "draft", autoResume: true };
  try {
    session.intents.save({ action: "resume", returnTo, data });
    session.intents.restore();
    expect(storage.get("auth.home-draft")).toBe(legacy ? "draft" : null);
    session.intents.cancel();
    expect(session.intents.read()?.intent.data?.autoResume).toBe(!legacy);
  } finally {
    storage.remove("auth.home-draft");
    session.intents.clear();
  }
});

it("E1: intent survives round-trip, cleared once cannot revive under dualWrite:true, expires at 30m", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
  const { stores, storage } = createMemoryStorage({ dualWrite: true });
  const intents1 = pendingIntents(storage);

  intents1.save({
    action: "create_project",
    returnTo: "/alpha/explore?a=1#h",
    idempotencyKey: "k-1",
    data: { instruction: "hello", prompt: "world" },
  });
  const intents2 = pendingIntents(storage);
  expect(intents2.read()?.intent.idempotencyKey).toBe("k-1");
  intents2.clear();
  expect(intents2.read()).toBeNull();
  expect(stores.session.has(storageKey("shell", "auth.pending-intent"))).toBe(false);
  expect(stores.session.has("openmotion.auth.pending-draft.v1")).toBe(false);

  intents2.save({ action: "export", returnTo: "/alpha" });
  vi.advanceTimersByTime(30 * 60_000 - 1);
  expect(intents2.read()?.intent.action).toBe("export");
  vi.advanceTimersByTime(1);
  expect(intents2.read()).toBeNull();
});

it("E2: auth_cancelled=1 strips query, clears non-draft intent, and disables autoResume on draft intent", async () => {
  stubLocation("/alpha/explore?auth_cancelled=1");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse(401, {})),
  );
  autoLoadIframes();
  const { storage } = createMemoryStorage();
  const intents = pendingIntents(storage);
  intents.save({
    action: "create_project",
    returnTo: "/motion/explore",
    data: { instruction: "keep me", autoResume: true },
  });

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
  session.start();
  expect(window.location.search).toBe("");
  expect(intents.read()?.intent.data).toEqual({ instruction: "keep me", autoResume: false });

  intents.save({ action: "open_settings", returnTo: "/alpha/explore" });
  intents.cancel();
  expect(intents.read()).toBeNull();
});

it("E3 [I3]: sessionStorage QuotaExceededError in savePendingIntent returns QUOTA_EXCEEDED", async () => {
  stubLocation();
  const { storage } = createMemoryStorage({ failOn: new Set(["set:session"]) });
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
  const host = createHostBridge({
    info: { hostKind: "test", shellVersion: "0.0.0", specVersion: "1", product: "fixture" },
    providers: [sessionProvider(session)],
  });

  const saveResult = await host.bridge.invoke("session@1", "savePendingIntent", {
    intent: { action: "create_project", returnTo: "/alpha/explore" },
  });
  expect(saveResult).toMatchObject({ ok: false, error: { code: "QUOTA_EXCEEDED" } });
});

it("E3b [I3]: sessionStorage QuotaExceededError in requestSignIn({ intent }) must not block sign-in", async () => {
  const { assigned } = stubLocation();
  const { storage } = createMemoryStorage({ failOn: new Set(["set:session"]) });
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
  const host = createHostBridge({
    info: { hostKind: "test", shellVersion: "0.0.0", specVersion: "1", product: "fixture" },
    providers: [
      chromeProvider({
        navigate() {},
        back() {},
        setTitle() {},
        setLeaveGuard() {},
        requestSignIn: session.requestSignIn,
      }),
    ],
  });

  const signInResult = await host.bridge.invoke("chrome@1", "requestSignIn", {
    returnTo: "/alpha/explore",
    intent: { action: "create_project", returnTo: "/alpha/explore" },
  });
  expect(signInResult).toEqual({ ok: true, data: { started: true } });
  expect(assigned).toHaveLength(1);
});

it("F1: open redirect payloads are rejected across all returnTo, prefix, and pricing entry points", async () => {
  const { assigned } = stubLocation();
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
    href: () => "//evil.example/from-href",
    accountChanged: () => {},
  });
  const host = createHostBridge({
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

  const payloads = [
    "https://evil.example/steal",
    "http://evil.example/steal",
    "//evil.example/steal",
    "/\\evil.example/steal",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "/ok\n//evil.example",
    "/ok\t/tab",
    "/alpha/../..//evil.example",
    "",
  ];

  for (const bad of payloads) {
    expect(await host.bridge.invoke("chrome@1", "requestSignIn", { returnTo: bad })).toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
    expect(
      await host.bridge.invoke("chrome@1", "requestSignIn", {
        intent: { action: "x", returnTo: bad },
      }),
    ).toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    expect(
      await host.bridge.invoke("session@1", "savePendingIntent", {
        intent: { action: "x", returnTo: bad },
      }),
    ).toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    expect(
      await host.bridge.invoke("session@1", "reportAuthFailure", { status: 401, returnTo: bad }),
    ).toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    expect(sessionApi(bad, bad).configured).toBe(false);
    expect(sessionApi(bad, bad).canSignIn).toBe(false);
  }

  expect(session.requestSignIn()).toBe(true);
  expect(new URL(assigned[0]!, location.origin).searchParams.get("returnTo")).toBe("/");
  expect(
    campaignPricingHref({
      pricing: "javascript:alert(1)",
      authHandoff: undefined,
      locale: "en",
      trackingProduct: "openmotion",
      source: "openmotion_onetap",
    }),
  ).toBeUndefined();
  expect(
    campaignPricingHref({
      pricing: "https://user:pass@open-design.ai/pricing",
      authHandoff: undefined,
      locale: "en",
      trackingProduct: "openmotion",
      source: "openmotion_onetap",
    }),
  ).toBeUndefined();
});

it("F2: One Tap idToken never enters storage, URL, or telemetry; opted-out tracking omits device_id", async () => {
  vi.useFakeTimers();
  const { assigned } = stubLocation();
  const secret = "eyJhbGciOiJSUzI1NiJ9.SUPER_SECRET_ID_TOKEN.SIG";
  let credentialCallback: ((value: { credential: string; select_by: string }) => void) | undefined;
  (window as Window & { google?: unknown }).google = {
    accounts: {
      id: {
        initialize(opts: { callback: (c: { credential: string; select_by: string }) => void }) {
          credentialCallback = opts.callback;
        },
        prompt() {
          credentialCallback?.({ credential: secret, select_by: "user" });
        },
      },
    },
  };
  let signedIn = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary"))
        return signedIn ? jsonResponse(200, signedInPayload()) : jsonResponse(401, {});
      if (url.includes("/one-tap/challenge"))
        return jsonResponse(200, { challengeId: "ch", nonce: "nn", clientId: "cid" });
      if (url.includes("/one-tap")) {
        signedIn = true;
        return jsonResponse(200, {
          authenticated: true,
          user: { appUserId: "app-user-1" },
          planTier: "free",
        });
      }
      return jsonResponse(404, {});
    }),
  );
  autoLoadIframes();
  const { stores, storage } = createMemoryStorage();
  const tracking = createTracking("/product-service", storage);
  const tracked: TrackEvent[] = [];
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: "https://open-design.ai/pricing",
    locale: "en",
    storage,
    tracking,
    trackingProduct: () => "openmotion",
    track: async (e) => {
      tracked.push(e);
      return { ok: true, data: { accepted: true } };
    },
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });

  session.start();
  await vi.advanceTimersByTimeAsync(2500);
  const allStored = JSON.stringify([...stores.local.entries(), ...stores.session.entries()]);
  expect(allStored).not.toContain(secret);
  expect(JSON.stringify(tracked)).not.toContain(secret);
  expect(JSON.stringify(assigned)).not.toContain(secret);

  tracking.setConsent(false);
  session.requestSignIn({ returnTo: "/alpha/explore" });
  expect(new URL(assigned.at(-1)!, location.origin).searchParams.has("device_id")).toBe(false);
});
