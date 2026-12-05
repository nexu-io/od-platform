// @vitest-environment happy-dom
import { observeVisibility } from "./visibility.fixture.ts";
import { storageKey } from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { createTracking } from "../tracking/tracking.ts";
import { createSession } from "./session.ts";
import { sessionSync, type SessionChange } from "./sync.ts";
import {
  createMemoryStorage,
  jsonResponse,
  signedInPayload,
  stubLocation,
  setupBroadcastBus,
  autoLoadIframes,
} from "./session-browser.fixture.ts";

it("D1: cross-tab sync drops stale timestamp, deduplicates revision, accepts same-ms newer revision", () => {
  const bus = setupBroadcastBus();
  const { storage } = createMemoryStorage();
  const received: SessionChange[] = [];
  const sync = sessionSync(storage, (type) => received.push(type));
  sync.start();

  bus.sendRaw({ type: "logout", revision: "r1", at: 100 });
  bus.sendRaw({ type: "login", revision: "r0", at: 99 });
  bus.sendRaw({ type: "logout", revision: "r1", at: 100 });
  bus.sendRaw({ type: "login", revision: "r2", at: 100 });

  expect(received).toEqual(["logout", "login"]);
});

it("D2 [I1]: peer logout aligns device id without double-rotating and clears stale recoveryReturnTo", async () => {
  setupBroadcastBus();
  const { assigned } = stubLocation("/beta/home");
  autoLoadIframes();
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
  const trackingA = createTracking("/product-service", storage);
  const trackingB = createTracking("/product-service", storage);
  const sessionA = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: trackingA,
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });
  const sessionB = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: trackingB,
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/beta/home",
    accountChanged: () => {},
  });

  sessionA.start();
  sessionB.start();
  await Promise.all([sessionA.getAccount(), sessionB.getAccount()]);
  const oldDevice = trackingA.getDeviceId();

  signedIn = false;
  await sessionB.reportAuthFailure({ status: 401, returnTo: "/alpha/private-project" });
  await sessionA.signOut();
  await new Promise((r) => setTimeout(r, 20));

  expect(trackingA.getDeviceId()).not.toBe(oldDevice);
  expect(trackingB.getDeviceId()).toBe(trackingA.getDeviceId());
  sessionB.requestSignIn();
  expect(assigned.at(-1)).toContain("returnTo=%2Fbeta%2Fhome");
});

it("D3: without BroadcastChannel, visibilitychange syncs and legacy logout does not override newer login", () => {
  const resume = observeVisibility();
  vi.stubGlobal("BroadcastChannel", undefined);
  const { stores, storage } = createMemoryStorage();
  const received: SessionChange[] = [];
  const sync = sessionSync(storage, (type) => received.push(type));
  sync.start();

  stores.local.set(storageKey("shell", "auth.logout-sync"), "1000");
  stores.local.set(
    storageKey("shell", "auth.sync"),
    JSON.stringify({ type: "login", revision: "rev-2", at: 2000 }),
  );
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  resume();
  expect(received).toEqual(["login"]);

  stores.local.set(storageKey("shell", "auth.logout-sync"), "3000");
  resume();
  expect(received).toEqual(["login", "logout"]);
});
