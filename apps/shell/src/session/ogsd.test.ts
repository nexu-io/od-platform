// @vitest-environment happy-dom
import { productionOrigin, productionGameShell } from "../../../../registry/production-site.ts";
import { expect, it, vi } from "vitest";
import { shellFetch } from "@opendesignai/shell-sdk";
import {
  ogsdApi,
  ogsdBase,
  ogsdOrigin,
  overlayOrigin,
  ogsdDual,
} from "../../../../registry/ogsd-game.ts";
import { parsePublicRegistry } from "../registry.ts";
import { createTracking } from "../tracking/tracking.ts";
import { createMemoryStorage, signedInPayload, stubLocation } from "./session-browser.fixture.ts";
import { createSession } from "./session.ts";
import { bindGameDocument } from "./ogsd.ts";

it("recognizes only an isolated Game document on the lane", () => {
  const settings = {
    ogsdGame: true,
    products: [{ name: "game" }],
    shellAssetPrefix: "/motion/_shell",
    services: { product: ogsdApi, auth: "/auth" },
  };
  expect(parsePublicRegistry(settings)).toBeUndefined();
  vi.stubGlobal("location", new URL(ogsdBase, ogsdOrigin));
  expect(parsePublicRegistry(settings)).toMatchObject({ ogsdGame: true, home: ogsdBase });
  expect(parsePublicRegistry({ ...settings, gameTestOidc: true })).toBeUndefined();
  expect(
    parsePublicRegistry({ ...settings, services: { product: ogsdApi, auth: "/auth/game" } }),
  ).toBeUndefined();
  const overlay = { ...settings, testOverlay: true };
  expect(parsePublicRegistry(overlay)).toBeUndefined();
  vi.stubGlobal("location", new URL(ogsdBase, overlayOrigin));
  expect(parsePublicRegistry(settings)).toBeUndefined();
  expect(parsePublicRegistry(overlay)).toMatchObject({ ogsdGame: true, home: ogsdBase });
  vi.stubGlobal("location", new URL("/motion", ogsdOrigin));
  expect(parsePublicRegistry(settings)).toBeUndefined();
});

function gameSession() {
  const { storage } = createMemoryStorage();
  return createSession({
    ogsdGame: true,
    product: ogsdApi,
    auth: "/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: createTracking(undefined, storage),
    trackingProduct: () => "fixture",
    track: async () => undefined,
    href: () => ogsdBase,
    accountChanged() {},
  });
}

it("restricts shared Test writes and paired billing to the current site", async () => {
  vi.stubGlobal("location", new URL(ogsdBase, overlayOrigin));
  const send = vi.fn<typeof fetch>(async () => Response.json(signedInPayload()));
  vi.stubGlobal("fetch", send);
  const session = gameSession();
  bindGameDocument(session, document);
  await session.getAccount();
  const path = ogsdApi + "/account/billing";
  await shellFetch(overlayOrigin + path);
  expect(String(send.mock.calls.at(-1)?.[0])).toBe(overlayOrigin + ogsdDual + path);
  expect(new Headers(send.mock.calls.at(-1)?.[1]?.headers).get("x-od-game-user")).toBe("user-1");
  await shellFetch(ogsdOrigin + path);
  expect(new Headers(send.mock.calls.at(-1)?.[1]?.headers).has("x-od-game-user")).toBe(false);
});

const deepLink = "/studios/game/projects/demo/versions/2?from=editor&tab=files#history";
it.each([
  [productionOrigin, deepLink, deepLink],
  [productionOrigin, "/studios/games/other", ogsdBase],
  [productionOrigin, "//outside.invalid/studios/game", ogsdBase],
  [productionOrigin, "/studios/game/../../auth/callback", ogsdBase],
  [productionOrigin, "/studios/game/%2e%2e/auth", ogsdBase],
  [productionOrigin, "/studios/game/_shell/assets/main.js", ogsdBase],
  [ogsdOrigin, deepLink, ogsdBase],
  [ogsdOrigin, "/studios/game/play/one?x=2", "/studios/game/play/one?x=2"],
] as const)("bounds Game login returns on %s for %s", (origin, returnTo, expected) => {
  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal("location", { origin, assign });
  const session = gameSession();
  expect(session.requestSignIn({ returnTo })).toBe(true);
  const login = new URL(assign.mock.calls[0]![0], origin);
  expect(login.pathname).toBe("/auth/login");
  expect(login.searchParams.get("returnTo")).toBe(expected);
});

it.each(["account_mismatch", "workspace_mismatch"])(
  "rechecks the original login and aborts stale writes after %s",
  async (code) => {
    const { assigned } = stubLocation();
    const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
    const send = vi.fn<typeof fetch>(async () => Response.json(signedInPayload()));
    vi.stubGlobal("fetch", send);
    const session = gameSession();
    bindGameDocument(session, document);
    await session.getAccount();
    const url = ogsdOrigin + ogsdApi;
    await shellFetch(url + "/games/demo/tuning/draft", { method: "PUT", body: "{}" });
    const init = send.mock.calls.at(-1)?.[1];
    expect(new Headers(init?.headers).get("x-od-game-user")).toBe("user-1");
    expect(new Headers(init?.headers).get("x-od-game-workspace")).toBe("personal");
    expect(init?.body).toBe("{}");
    await shellFetch(url + "/account/billing");
    expect(String(send.mock.calls.at(-1)?.[0])).toBe(
      ogsdOrigin + ogsdDual + ogsdApi + "/account/billing",
    );
    const path = "/games/locales/" + "a".repeat(64) + ".json";
    await shellFetch(ogsdOrigin + "/cloud-api" + path);
    expect(String(send.mock.calls.at(-1)?.[0])).toBe(url + path);
    expect(send.mock.calls.at(-1)?.[1]?.credentials).toBe("omit");
    session.requestSignIn({ returnTo: "/auth/callback" });
    const login = new URL(assigned[0]!, ogsdOrigin);
    expect(login.pathname).toBe("/auth/login");
    expect(login.searchParams.get("returnTo")).toBe(ogsdBase);
    const calls = send.mock.calls.length;
    expect(await session.reportAuthFailure({ status: 403, code: "FORBIDDEN" })).toEqual({
      handled: false,
    });
    expect(send.mock.calls).toHaveLength(calls);
    const change =
      code === "account_mismatch"
        ? { user: { id: "user-2", appUserId: "app-user-2", displayName: "Bob" } }
        : { activeWorkspace: { id: "studio", name: "Studio", role: "editor" } };
    send.mockResolvedValueOnce(Response.json(signedInPayload(change)));
    expect(await session.reportAuthFailure({ status: 403, code })).toMatchObject({ handled: true });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(send.mock.calls).toHaveLength(calls + 1);
    expect(init?.signal?.aborted).toBe(true);
    await expect(
      shellFetch(url + "/games/demo/tuning/draft", { method: "PUT" }),
    ).rejects.toMatchObject({ name: "AbortError" });
  },
);

it("keeps production Game assets independent from the Motion mount and Test origin", () => {
  const settings = {
    ogsdGame: true,
    products: [{ name: "game" }],
    shellAssetPrefix: productionGameShell,
    services: { product: ogsdApi, auth: "/auth" },
  };
  vi.stubGlobal("location", new URL(ogsdBase + "/deep/link", productionOrigin));
  expect(parsePublicRegistry(settings)?.pairedGame).toBe(false);
  expect(parsePublicRegistry({ ...settings, pairedGame: true })?.pairedGame).toBe(true);
  expect(parsePublicRegistry(settings)).toMatchObject({ ogsdGame: true, home: ogsdBase });
  expect(parsePublicRegistry({ ...settings, shellAssetPrefix: "/motion/_shell" })).toBeUndefined();
  vi.stubGlobal("location", new URL(ogsdBase, ogsdOrigin));
  expect(parsePublicRegistry(settings)).toBeUndefined();
});
