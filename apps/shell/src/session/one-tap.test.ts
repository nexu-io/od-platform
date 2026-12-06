// @vitest-environment happy-dom
import { type TrackEvent } from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { createTracking } from "../tracking/tracking.ts";
import { createSession } from "./session.ts";
import {
  createMemoryStorage,
  jsonResponse,
  stubLocation,
  autoLoadIframes,
} from "./session-browser.fixture.ts";

it("B1: One Tap cancelled before 2s delay never calls challenge or loads GIS script", async () => {
  vi.useFakeTimers();
  stubLocation();
  const fetched: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return jsonResponse(401, {});
    }),
  );
  autoLoadIframes();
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

  session.start();
  await vi.advanceTimersByTimeAsync(100);
  session.requestSignIn({ returnTo: "/alpha/explore" });
  await vi.advanceTimersByTimeAsync(3000);

  expect(fetched.filter((u) => u.includes("/one-tap"))).toHaveLength(0);
  expect(document.querySelector('script[src*="accounts.google.com"]')).toBeNull();
});

it("B2: One Tap cancel after prompt calls google.cancel() and ignores late credential callback", async () => {
  vi.useFakeTimers();
  const { assigned } = stubLocation();
  let savedCallback: ((cred: { credential?: string; select_by?: string }) => void) | undefined;
  const cancelSpy = vi.fn<() => void>();
  (window as Window & { google?: unknown }).google = {
    accounts: {
      id: {
        initialize(opts: { callback: typeof savedCallback }) {
          savedCallback = opts.callback;
        },
        prompt() {},
        cancel: cancelSpy,
      },
    },
  };
  const exchanged: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/account/summary")) return jsonResponse(401, {});
      if (url.includes("/one-tap/challenge"))
        return jsonResponse(200, { challengeId: "ch-1", nonce: "n-1", clientId: "cid-1" });
      if (url.includes("/one-tap")) {
        exchanged.push(init?.body);
        return jsonResponse(200, { authenticated: true, planTier: "free" });
      }
      return jsonResponse(404, {});
    }),
  );
  autoLoadIframes();
  const { storage } = createMemoryStorage();
  const tracked: TrackEvent[] = [];
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: "https://open-design.ai/pricing",
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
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
  session.requestSignIn({ returnTo: "/alpha/explore" });
  expect(cancelSpy).toHaveBeenCalledTimes(1);

  savedCallback?.({ credential: "SECRET_LATE_JWT_TOKEN", select_by: "user" });
  await vi.advanceTimersByTimeAsync(500);

  expect(exchanged).toHaveLength(0);
  expect(assigned.filter((u) => u.includes("pricing"))).toHaveLength(0);
  expect(JSON.stringify(tracked)).not.toContain("SECRET_LATE_JWT_TOKEN");
});

it("B3: One Tap suppressed via URL param strips query; exchange failure shows error", async () => {
  vi.useFakeTimers();
  const { assigned } = stubLocation("/alpha/explore?od_onetap_suppress=1&keep=yes");
  const fetched: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return jsonResponse(401, {});
    }),
  );
  autoLoadIframes();
  const { storage } = createMemoryStorage();
  const tracked: TrackEvent[] = [];
  const session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: "https://open-design.ai/pricing",
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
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
  expect(window.location.search).toBe("?keep=yes");
  expect(fetched.filter((u) => u.includes("/one-tap"))).toHaveLength(0);
  expect(tracked).toContainEqual(
    expect.objectContaining({
      event: "onetap_prompt_observed",
      properties: expect.objectContaining({ outcome: "suppressed_after_logout" }),
    }),
  );

  const { storage: s2 } = createMemoryStorage();
  const tracked2: TrackEvent[] = [];
  let credentialCallback: ((value: { credential: string; select_by: string }) => void) | undefined;
  (window as Window & { google?: unknown }).google = {
    accounts: {
      id: {
        initialize(opts: { callback: (c: { credential: string; select_by: string }) => void }) {
          credentialCallback = opts.callback;
        },
        prompt() {
          credentialCallback?.({ credential: "BAD_JWT", select_by: "btn" });
        },
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/summary")) return jsonResponse(401, {});
      if (url.includes("/one-tap/challenge"))
        return jsonResponse(200, { challengeId: "c", nonce: "n", clientId: "cid" });
      if (url.includes("/one-tap")) return jsonResponse(401, { code: "INVALID_ID_TOKEN" });
      return jsonResponse(404, {});
    }),
  );
  const session2 = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: "https://open-design.ai/pricing",
    locale: "en",
    storage: s2,
    tracking: createTracking("/product-service", s2),
    trackingProduct: () => "openmotion",
    track: async (e) => {
      tracked2.push(e);
      return { ok: true, data: { accepted: true } };
    },
    href: () => "/alpha/explore",
    accountChanged: () => {},
  });
  session2.start();
  await vi.advanceTimersByTimeAsync(2500);
  expect(session2.snapshot().message).toBe("One Tap sign-in failed. Please try again.");
  expect(tracked2).toContainEqual(
    expect.objectContaining({
      event: "onetap_login_failed",
      properties: expect.objectContaining({ error_code: "INVALID_ID_TOKEN" }),
    }),
  );
  expect(assigned).toHaveLength(0);
});
