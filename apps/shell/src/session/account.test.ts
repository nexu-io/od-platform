// @vitest-environment happy-dom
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

it("G1: accountChanged fires in exact state transition order without duplicates", async () => {
  stubLocation();
  let signedIn = false;
  let ws = 0;
  const workspaces = [
    { id: "personal", name: "Personal", role: "owner" },
    { id: "studio", name: "Studio", role: "editor" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/account/summary")) {
        return signedIn
          ? jsonResponse(200, signedInPayload({ activeWorkspace: workspaces[ws], workspaces }))
          : jsonResponse(401, {});
      }
      if (url.includes("/account/workspaces/switch")) {
        const parsed = JSON.parse(String(init?.body)) as { workspaceId: string };
        ws = workspaces.findIndex((w) => w.id === parsed.workspaceId);
        return jsonResponse(200, { ok: true });
      }
      if (url.includes("/auth/logout")) {
        signedIn = false;
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(404, {});
    }),
  );
  autoLoadIframes();
  const { storage } = createMemoryStorage();
  const trace: string[] = [];
  let session!: ReturnType<typeof createSession>;
  session = createSession({
    product: "/product-service",
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: createTracking("/product-service", storage),
    trackingProduct: () => "openmotion",
    track: async () => ({ ok: true, data: { accepted: true } }),
    href: () => "/alpha/explore",
    accountChanged(account) {
      expect(session.snapshot().account).toEqual(account);
      trace.push(`${account.state}:${account.workspace?.id ?? "-"}`);
    },
  });

  await session.getAccount();
  signedIn = true;
  await session.getAccount(true);
  await session.getAccount();
  await session.switchWorkspace("studio");
  signedIn = false;
  await session.reportAuthFailure({ status: 401 });
  await session.reportAuthFailure({ status: 401 });
  signedIn = true;
  await session.getAccount(true);
  await session.signOut();

  expect(trace).toEqual([
    "signed-out:-",
    "signed-in:personal",
    "signed-in:studio",
    "reauth-required:-",
    "signed-in:studio",
    "signed-out:-",
  ]);
});

it("G2: workspace switch refreshes cache, ignores invalid/same id, preserves cache on 500, recovers on 401", async () => {
  stubLocation();
  let ws = 0;
  let switchStatus = 200;
  let summaryCalls = 0;
  let switchCalls = 0;
  const workspaces = [
    { id: "personal", name: "Personal", role: "owner" },
    { id: "studio", name: "Studio", role: "editor" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/account/summary")) {
        summaryCalls += 1;
        if (switchStatus === 401) return jsonResponse(401, {});
        return jsonResponse(200, signedInPayload({ activeWorkspace: workspaces[ws], workspaces }));
      }
      if (url.includes("/account/workspaces/switch")) {
        switchCalls += 1;
        if (switchStatus !== 200) return jsonResponse(switchStatus, {});
        const parsed = JSON.parse(String(init?.body)) as { workspaceId: string };
        ws = workspaces.findIndex((w) => w.id === parsed.workspaceId);
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(404, {});
    }),
  );
  autoLoadIframes();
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

  expect((await session.getAccount()).workspace?.id).toBe("personal");
  expect((await session.getAccount()).workspace?.id).toBe("personal");
  expect(summaryCalls).toBe(1);

  await session.switchWorkspace("personal");
  await session.switchWorkspace("nonexistent");
  expect(switchCalls).toBe(0);

  switchStatus = 500;
  await session.switchWorkspace("studio");
  expect((await session.getAccount()).workspace?.id).toBe("personal");
  expect(session.snapshot().message).toBe("Could not switch workspaces. Please try again.");

  switchStatus = 200;
  await session.switchWorkspace("studio");
  expect(summaryCalls).toBe(2);
  expect((await session.getAccount()).workspace?.id).toBe("studio");
  expect(summaryCalls).toBe(2);

  switchStatus = 401;
  await session.switchWorkspace("personal");
  expect(session.snapshot().account.state).toBe("reauth-required");
});
