// @vitest-environment happy-dom
import { productionOrigin, productionGameShell } from "../../../../registry/production-site.ts";
import { afterEach, expect, it, vi } from "vitest";
import { shellFetch } from "@opendesignai/shell-sdk";
import {
  gameSubscription,
  gameBillingPath,
  ogsdApi,
  ogsdBase,
  ogsdOrigin,
  overlayOrigin,
  ogsdDual,
} from "../../../../registry/ogsd-game.ts";
import { prepareRequest } from "../../../../registry/release.ts";
import {
  studioGame,
  studioMotion,
  studioOrigin,
  studioLegacyTestOrigin,
} from "../../../../registry/studio.ts";
import * as registry from "../registry.ts";
import { chromeProvider } from "../bridge/chrome.ts";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { browserStorage } from "../storage/persistence.ts";
import { parsePublicRegistry } from "../registry.ts";
import { installHistoryCoordinator } from "../routing/history.ts";
import { createShell } from "../shell.ts";
import { createTracking } from "../tracking/tracking.ts";
import {
  autoLoadIframes,
  createMemoryStorage,
  signedInPayload,
  stubLocation,
} from "./session-browser.fixture.ts";
import { createSession } from "./session.ts";
import { bindGameDocument, independentGame, gameReturn } from "./ogsd.ts";
import { switchKey, optOut, changeKey } from "./startup-session.ts";

afterEach(() => {
  browserStorage("local").removeItem(optOut);
  browserStorage("local").removeItem(changeKey);
});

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

function gameSession(
  studio = false,
  studioLegacyTest?: true,
  storage = createMemoryStorage().storage,
  accountChanged = () => {},
) {
  return createSession({
    ogsdGame: true,
    studioLegacyTest,
    ...(studio && { studio: studioGame.studio }),
    product: studio ? studioGame.services.product : ogsdApi,
    auth: studio ? studioGame.services.auth : "/auth",
    pricing: studio ? undefined : gameSubscription,
    locale: "en",
    storage,
    tracking: createTracking(undefined, storage),
    trackingProduct: () => "fixture",
    track: async () => undefined,
    href: () => ogsdBase,
    accountChanged,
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

it("requires an explicit sm legacy binding outside Studio", async () => {
  const data = {
    products: [{ name: "game" }],
    shellAssetPrefix: productionGameShell,
    ogsdGame: true,
    pairedGame: false,
    testOverlay: true,
    exitOrigin: studioLegacyTestOrigin,
    services: { product: ogsdApi, auth: "/auth" },
  };
  vi.spyOn(registry, "shellAssetBase", "get").mockReturnValue(productionGameShell);
  const reload = vi.fn<() => void>();
  vi.stubGlobal("location", Object.assign(new URL(deepLink, studioLegacyTestOrigin), { reload }));
  expect(parsePublicRegistry(data)).toBeUndefined();
  expect(independentGame()).toBe(false);
  Object.assign(data, { studioLegacyTest: true });
  expect(parsePublicRegistry(data)).toMatchObject({
    ogsdGame: true,
    pairedGame: false,
    studioLegacyTest: true,
  });
  for (const invalid of [
    { testOverlay: undefined },
    { exitOrigin: undefined },
    { exitOrigin: overlayOrigin },
    { shellAssetPrefix: "/motion/_shell" },
  ])
    expect(parsePublicRegistry({ ...data, ...invalid })).toBeUndefined();
  const legacy = parsePublicRegistry(data)?.studioLegacyTest;
  expect(independentGame(legacy)).toBe(true);
  expect(gameReturn(deepLink, legacy)).toBe(deepLink);
  const send = vi.fn<typeof fetch>(async () => Response.json(signedInPayload()));
  vi.stubGlobal("fetch", send);
  const session = gameSession(false, legacy);
  bindGameDocument(session, document, false);
  await session.getAccount();
  await shellFetch(studioLegacyTestOrigin + ogsdApi + "/account/billing");
  expect(new Headers(send.mock.lastCall?.[1]?.headers).get("x-od-game-user")).toBe("user-1");
  await session.signOut();
  expect(send.mock.lastCall?.[0]).toBe("/auth/logout");
  expect(reload).toHaveBeenCalledOnce();
  session.dispose();
  Reflect.deleteProperty(document, prepareRequest);
});

it.each([
  studioOrigin,
  "https://pr-659.open-design-landing-staging.pages.dev",
  studioLegacyTestOrigin,
])("scopes Game requests and login returns to the Studio document on %s", async (origin) => {
  vi.spyOn(registry, "shellAssetBase", "get").mockReturnValue(studioGame.shellAssetPrefix);
  const location = new URL(studioGame.home, origin);
  const assign = vi.fn<(href: string) => void>();
  vi.stubGlobal("location", Object.assign(location, { assign }));
  vi.spyOn(document, "baseURI", "get").mockReturnValue(location.href);
  expect(independentGame()).toBe(true);
  const send = vi.fn<typeof fetch>(async (input) =>
    Response.json(
      String(input).endsWith("/logout")
        ? { ok: true }
        : String(input).endsWith("/resolve")
          ? { current: null }
          : signedInPayload(),
    ),
  );
  vi.stubGlobal("fetch", send);
  const session = gameSession(true);
  bindGameDocument(session, document, false, true);
  try {
    const api = origin + studioGame.serviceBase;
    expect((await session.getAccount()).user?.id).toBe("user-1");
    expect(send.mock.calls[0]?.[0]).toBe("/studio/_api/game/account/summary");
    for (const [path, method] of [
      ["/games/demo/tuning/draft", "PUT"],
      ["/account/billing", "GET"],
    ] as const) {
      await shellFetch(api + path, { method });
      const [url, init] = send.mock.lastCall!;
      expect(String(url)).toBe(api + path);
      const headers = new Headers(init?.headers);
      expect(headers.get("x-od-game-user")).toBe("user-1");
      expect(headers.get("x-od-game-workspace")).toBe("personal");
    }
    const locale = "/games/locales/" + "a".repeat(64) + ".json";
    await shellFetch(origin + "/cloud-api" + locale);
    expect(String(send.mock.lastCall?.[0])).toBe(api + locale);
    expect(send.mock.lastCall?.[1]?.credentials).toBe("omit");
    await expect(
      shellFetch(api + "/web-publish/motion/demo", { method: "POST" }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await session.signOut();
    const requests = send.mock.calls.filter(([url]) => String(url).endsWith("/current/logout"));
    expect(requests.map(([url]) => url)).toEqual([
      studioGame.services.auth + "/current/logout",
      studioMotion.services.auth + "/current/logout",
    ]);
    for (const [, init] of requests) {
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).has("x-od-game-user")).toBe(false);
    }
    for (const path of [
      "//outside.invalid",
      "/studio/game/_svc",
      "/studio/game/_shell/x",
      "/studio/game/_Api/action",
      "/studio/motion/",
      "/studio/game/%252f",
      "/studios/game/editor/demo?x#y",
    ]) {
      const expected = path.startsWith("/studios/game/")
        ? "/studio/game/editor/demo?x#y"
        : studioGame.home;
      expect(gameReturn(path)).toBe(expected);
      expect(session.requestSignIn({ returnTo: path })).toBe(true);
      const login = new URL(assign.mock.lastCall![0], origin);
      expect(login.pathname).toBe(studioGame.services.auth + "/login");
      expect(login.searchParams.get("returnTo")).toBe(expected);
    }
  } finally {
    session.dispose();
    Reflect.deleteProperty(document, prepareRequest);
  }
});
function guest(accountChanged?: () => void) {
  vi.useFakeTimers();
  const { assigned } = stubLocation(ogsdBase);
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", send);
  const { storage } = createMemoryStorage();
  const session = gameSession(false, undefined, storage, accountChanged);
  bindGameDocument(session, document);
  return { session, send, storage, assigned, reload };
}

it.each(["hit", "miss", "offline"])(
  "checks Game once in a hidden iframe on a silent %s",
  async (outcome) => {
    const { session, send, assigned, reload } = guest();
    const frames = autoLoadIframes(() => {
      if (outcome === "hit") send.mockResolvedValueOnce(Response.json(signedInPayload()));
      if (outcome === "offline") send.mockRejectedValueOnce(new TypeError());
    });
    const create = vi.spyOn(document, "createElement");
    const [first, concurrent] = await Promise.all([session.getAccount(), session.getAccount()]);
    const expected = outcome === "hit" ? "signed-in" : "signed-out";
    expect(first.state).toBe(expected);
    expect(concurrent.state).toBe(expected);
    expect(frames).toHaveLength(1);
    const url = new URL(frames[0]!);
    expect(url.pathname).toBe("/auth/login");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      returnTo: "/auth/silent-complete",
      prompt: "none",
      hook_id: "silent_sync",
    });
    const frame = create.mock.results.find(
      ({ value }) => value instanceof HTMLIFrameElement,
    )?.value;
    expect(frame).toMatchObject({ hidden: true, tabIndex: -1, isConnected: false });
    expect(send.mock.calls[1]?.[0]).toBe(ogsdApi + "/account/summary?refresh=true");
    expect(session.snapshot().message).toBe("");
    await vi.advanceTimersByTimeAsync(2100);
    const challenges = send.mock.calls.filter(([path]) =>
      String(path).includes("one-tap/challenge"),
    );
    expect(challenges).toHaveLength(outcome === "miss" ? 1 : 0);
    expect(assigned).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    session.dispose();
  },
);

it.each(["signed in", "signed out explicitly", "legacy opt-out", "pending logout"])(
  "skips silent login and One Tap for Game when %s",
  async (state) => {
    const { session, storage, send } = guest();
    const frames = autoLoadIframes();
    if (state === "signed in") send.mockResolvedValueOnce(Response.json(signedInPayload()));
    if (state === "signed out explicitly") storage.set("auth.silent-opt-out", "1");
    if (state === "legacy opt-out")
      browserStorage("local").setItem("om_od_silent_signin_opt_out", "1");
    if (state === "pending logout") browserStorage("local").setItem("ogsd.logoutPending.v1", "1");
    try {
      expect((await session.getAccount()).state).toBe(
        state === "signed in" ? "signed-in" : "signed-out",
      );
      await vi.advanceTimersByTimeAsync(8000);
      expect(frames).toHaveLength(0);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      session.dispose();
      browserStorage("local").removeItem("om_od_silent_signin_opt_out");
      browserStorage("local").removeItem("ogsd.logoutPending.v1");
    }
  },
);

async function oneTapGuest(summary = Promise.resolve(Response.json(signedInPayload()))) {
  const fixture = guest();
  return { ...fixture, ...(await promptGame(fixture, "pro", summary)) };
}

async function promptGame(
  { session, send }: Pick<ReturnType<typeof guest>, "session" | "send">,
  planTier: string,
  summary: Promise<Response>,
) {
  const frames = autoLoadIframes();
  const prompt = vi.fn<() => void>();
  const cancel = vi.fn<() => void>();
  let credential: ((data: { credential: string }) => void) | undefined;
  vi.stubGlobal("google", {
    accounts: {
      id: {
        prompt,
        cancel,
        initialize: (options: { callback: typeof credential }) => {
          credential = options.callback;
        },
      },
    },
  });
  await session.getAccount();
  send
    .mockResolvedValueOnce(Response.json({ challengeId: "ch", clientId: "client", nonce: "nonce" }))
    .mockResolvedValueOnce(Response.json({ authenticated: true, planTier }))
    .mockReturnValueOnce(summary);
  await vi.advanceTimersByTimeAsync(2100);
  expect(prompt).toHaveBeenCalledOnce();
  return {
    frames,
    cancel,
    submit: () => credential?.({ credential: "fixture" }),
  };
}

for (const mode of ["standalone", "account_mismatch", "workspace_mismatch"]) {
  it.each(["free", "go", "pro"])(`keeps %s Game One Tap in place with ${mode}`, async (tier) => {
    vi.useFakeTimers();
    const pairedGame = mode !== "standalone";
    const url = new URL(ogsdBase, productionOrigin);
    const assign = vi.fn<Location["assign"]>();
    const reload = vi.fn<Location["reload"]>();
    vi.stubGlobal("location", Object.assign(url, { assign, reload }));
    vi.spyOn(document, "baseURI", "get").mockReturnValue(url.href);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
    vi.stubGlobal("fetch", send);
    const shell = createShell({
      registry: {
        products: [{ name: "game" }],
        services: { product: ogsdApi, auth: "/auth" },
        links: { pricing: gameSubscription, billingConsole: gameSubscription },
        ogsdGame: true,
        pairedGame,
      },
      loaders: [],
      history: installHistoryCoordinator(),
      languages: ["en"],
      ask: () => true,
      setDocumentTitle() {},
      defaultTitle: "Game",
    });
    const { session, billing } = shell;
    const track = vi.spyOn(shell, "trackShell");
    const navigate = vi.spyOn(shell.navigation, "navigate");
    bindGameDocument(session, document, pairedGame);
    billing.game!.start();
    try {
      const summary = Response.json(signedInPayload({ upgradeHandoffEnabled: undefined }));
      const { frames, submit } = await promptGame(
        { session, send },
        tier,
        Promise.resolve(summary),
      );
      send.mockResolvedValueOnce(
        pairedGame
          ? Response.json({ code: mode }, { status: 403 })
          : Response.json({ billing: { plan: tier }, upgradeHandoffEnabled: true }),
      );
      submit();
      await vi.advanceTimersByTimeAsync(10);
      expect(session.snapshot().account.state).toBe("signed-in");
      expect(frames).toHaveLength(1);
      expect(new URL(String(send.mock.lastCall?.[0]), productionOrigin).pathname).toBe(
        (pairedGame ? ogsdDual : "") + gameBillingPath,
      );
      expect(billing.game!.snapshot().upgradeHandoffEnabled).toBe(false);
      expect(assign).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(track.mock.lastCall?.[0]).toMatchObject({
        event: "onetap_login_success",
        properties: { plan_tier: tier, post_login_action: "in_place" },
      });
    } finally {
      session.dispose();
      shell.history.dispose();
    }
  });
}

const like = { action: "like", returnTo: ogsdBase, idempotencyKey: "game-1" };

async function popupGuest(blocked = false, accountChanged?: () => void) {
  const fixture = guest(accountChanged);
  const { session, storage } = fixture;
  storage.set("auth.silent-opt-out", "1");
  await session.getAccount();
  const product = createProductBridge("game", [
    chromeProvider({
      navigate() {},
      back() {},
      setTitle() {},
      setLeaveGuard() {},
      requestSignIn: session.requestSignIn,
      popupSignIn: session.popupSignIn!,
    }),
  ]);
  const child = { closed: false, close: vi.fn<() => void>() } as unknown as Window;
  const open = vi.spyOn(window, "open").mockReturnValue(blocked ? null : child);
  const listen = vi.spyOn(window, "addEventListener");
  const start = (caller?: AbortSignal) =>
    product.bridge.invoke(
      "chrome@1",
      "requestSignIn",
      {
        popup: true,
        intent: like,
        returnTo: "/auth/callback",
        hookId: "like",
      },
      caller ? { signal: caller } : undefined,
    );
  const login = () => new URL(String(open.mock.lastCall?.[0]), location.origin);
  const signal = (status = "success") => ({
    type: "om:auth-popup-result",
    status,
    attemptId: login().searchParams.get("popup_id"),
    ts: Date.now(),
  });
  function message(data = signal(), origin = location.origin, source = child) {
    const handler = listen.mock.calls.find(([name]) => name === "message")?.[1];
    if (typeof handler === "function")
      handler(new MessageEvent("message", { origin, source, data }));
  }
  return { ...fixture, child, product, start, message, login, signal, open };
}

it("verifies the matching Game popup once and keeps the document and intent for the new owner", async () => {
  const f = await popupGuest();
  const result = f.start();
  expect(f.open).toHaveBeenCalledOnce();
  expect(f.login().pathname).toBe("/auth/login");
  expect(Object.fromEntries(f.login().searchParams)).toMatchObject({
    popup: "1",
    popup_id: expect.stringMatching(/^[a-z0-9-]{36}$/u),
    returnTo: ogsdBase,
    hook_id: "like",
  });
  expect(await f.product.bridge.capabilities()).toMatchObject([
    { name: "chrome", version: "1.1.0" },
  ]);
  expect(await f.start()).toMatchObject({ ok: false, error: { code: "BUSY" } });
  f.message(f.signal(), "https://outside.invalid");
  f.message(f.signal(), location.origin, window);
  f.message({ ...f.signal(), attemptId: "unrelated" });
  f.message({ ...f.signal(), ts: Date.now() - 5000 });
  f.session.revalidate();
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.session.intents.read()).toBeNull();
  f.send.mockResolvedValueOnce(Response.json(signedInPayload()));
  f.message();
  f.message();
  expect(await result).toEqual({ ok: true, data: { started: true } });
  expect(f.session.snapshot().account.state).toBe("signed-in");
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.session.intents.read()?.intent).toEqual(like);
  f.session.intents.clear();
  expect(f.session.intents.read()).toBeNull();
  expect(f.reload).not.toHaveBeenCalled();
  expect(f.assigned).toEqual([]);
  expect(f.child.close).toHaveBeenCalledOnce();
  await shellFetch(ogsdOrigin + ogsdApi + "/games/one/like", { method: "POST" });
  expect(new Headers(f.send.mock.lastCall?.[1]?.headers).get("x-od-game-user")).toBe("user-1");
});

it.each([
  ["blocked", "POLICY_DENIED"],
  ["disconnected", "TIMEOUT"],
  ["cancelled", "USER_DENIED"],
  ["timeout", "TIMEOUT"],
  ["unmount", "ABORTED"],
  ["error", "VERIFICATION_FAILED"],
  ["success", "VERIFICATION_FAILED"],
])("ends a %s Game popup without redirect or stale intent", async (outcome, code) => {
  const f = await popupGuest(outcome === "blocked");
  const result = f.start();
  if (outcome === "unmount") f.product.close();
  else if (outcome === "timeout") await vi.advanceTimersByTimeAsync(300_000);
  else if (outcome === "disconnected") {
    Object.defineProperty(f.child, "closed", { value: true });
    await vi.advanceTimersByTimeAsync(300_000);
  } else if (outcome !== "blocked") f.message(f.signal(outcome));
  expect(await result).toMatchObject({ ok: false, error: { code } });
  expect(f.send).toHaveBeenCalledTimes(outcome === "success" ? 2 : 1);
  f.message();
  expect(f.session.snapshot().account.state).toBe("signed-out");
  expect(f.session.intents.read()).toBeNull();
  expect(f.assigned).toEqual([]);
  expect(f.reload).not.toHaveBeenCalled();
});

it("ends a stalled Game sync quietly and shares it with a guest 401", async () => {
  const { session, assigned, send, reload } = guest();
  const append = vi.spyOn(document.body, "appendChild").mockImplementation((node) => node);
  const checking = session.getAccount();
  await vi.advanceTimersByTimeAsync(1000);
  const recovery = session.reportAuthFailure({ status: 401 });
  expect(append).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(4000);
  expect((await checking).state).toBe("signed-out");
  expect(await recovery).toMatchObject({ sessionExpired: false });
  await session.reportAuthFailure({ status: 401 });
  expect(append).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(2);
  expect(session.snapshot().message).toBe("");
  expect(assigned).toEqual([]);
  expect(reload).not.toHaveBeenCalled();
  session.dispose();
});

it("drops a popup completion after the session changed in another tab", async () => {
  const f = await popupGuest();
  const pending = f.start();
  f.storage.set("auth.sync", "newer");
  f.send.mockResolvedValueOnce(Response.json(signedInPayload()));
  f.message();
  expect(await pending).toMatchObject({ ok: false, error: { code: "VERIFICATION_FAILED" } });
  expect(f.session.intents.read()).toBeNull();
  expect(f.session.snapshot().account.state).toBe("signed-out");
});

it("does not publish a late popup refresh after unmount", async () => {
  const f = await popupGuest();
  const pending = f.start();
  const response = Promise.withResolvers<Response>();
  f.send.mockReturnValueOnce(response.promise);
  f.message();
  expect(f.send).toHaveBeenCalledTimes(2);
  f.product.close();
  response.resolve(Response.json(signedInPayload()));
  expect(await pending).toMatchObject({ ok: false, error: { code: "ABORTED" } });
  await vi.advanceTimersByTimeAsync(10);
  expect(f.session.intents.read()).toBeNull();
  expect(f.session.snapshot().account.state).toBe("signed-out");
});

it("accepts the matching Game storage callback across a disconnected opener", async () => {
  const f = await popupGuest();
  const listen = vi.spyOn(window, "addEventListener");
  const pending = f.start();
  Object.defineProperty(f.child, "closed", { value: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(3000);
  const handler = listen.mock.calls.find(([name]) => name === "storage")?.[1];
  if (typeof handler !== "function") throw new Error("Missing storage listener");
  const send = (newValue: string) =>
    handler(new StorageEvent("storage", { key: "om_auth_popup_signal_v1", newValue }));
  send("{");
  send(JSON.stringify({ ...f.signal(), attemptId: "another" }));
  expect(f.send).toHaveBeenCalledOnce();
  f.send.mockResolvedValueOnce(Response.json(signedInPayload()));
  send(JSON.stringify(f.signal()));
  expect(await pending).toEqual({ ok: true, data: { started: true } });
  expect(f.reload).not.toHaveBeenCalled();
});

it("does not save a Game intent if accountChanged aborts the popup invocation", async () => {
  const caller = new AbortController();
  const changed = vi.fn<() => void>();
  const f = await popupGuest(false, changed);
  changed.mockImplementation(() => caller.abort());
  const result = f.start(caller.signal);
  f.send.mockResolvedValueOnce(Response.json(signedInPayload()));
  f.message();
  expect(await result).toMatchObject({ ok: false, error: { code: "ABORTED" } });
  expect(f.session.snapshot().account.state).toBe("signed-in");
  expect(f.session.intents.read()).toBeNull();
});

function watchSwitch() {
  const listen = vi.spyOn(window, "addEventListener");
  return () => {
    const handler = listen.mock.calls.find(([name]) => name === "storage")?.[1];
    if (typeof handler !== "function") throw new Error("Missing storage listener");
    handler(new StorageEvent("storage", { key: switchKey }));
  };
}

it("aborts the Game iframe immediately on a peer switch", async () => {
  const switchAccount = watchSwitch();
  const { session, send, reload } = guest();
  const append = vi.spyOn(document.body, "appendChild").mockImplementation((node) => node);
  const reading = session.getAccount();
  await vi.advanceTimersByTimeAsync(10);
  const frame = append.mock.calls[0]![0];
  const remove = vi.spyOn(frame as HTMLIFrameElement, "remove");
  switchAccount();
  expect(remove).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalled();
  await reading;
  expect(send).toHaveBeenCalledOnce();
});

it("cancels a displayed Game prompt on a peer switch and ignores late credentials", async () => {
  const switchAccount = watchSwitch();
  const { cancel, submit, send } = await oneTapGuest();
  switchAccount();
  submit();
  expect(cancel).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(3);
});

it("rechecks the Game marker during the One Tap delay before the storage event", async () => {
  const { session, send, storage } = guest();
  autoLoadIframes();
  await session.getAccount();
  storage.set("auth.sync", "another");
  await vi.advanceTimersByTimeAsync(2100);
  expect(send.mock.calls.map(([path]) => path)).not.toContain("/auth/one-tap/challenge");
  session.dispose();
});

it("checks for a pending switch immediately before exchanging Game credentials", async () => {
  const { submit, send, session } = await oneTapGuest();
  const store = browserStorage("local");
  store.setItem(switchKey, JSON.stringify({ v: 1, id: "another", via: "switch", at: Date.now() }));
  try {
    submit();
    await vi.advanceTimersByTimeAsync(10);
    expect(send.mock.calls.map(([path]) => path)).not.toContain("/auth/one-tap");
    expect(session.snapshot().account.state).not.toBe("signed-in");
  } finally {
    store.removeItem(switchKey);
    session.dispose();
  }
});

it.each(["silent", "One Tap"])(
  "discards a stale Game %s identity before publishing",
  async (mode) => {
    const response = Promise.withResolvers<Response>();
    const fixture = mode === "One Tap" ? await oneTapGuest(response.promise) : guest();
    const { session, storage, send } = fixture;
    if ("submit" in fixture && typeof fixture.submit === "function") fixture.submit();
    else {
      autoLoadIframes();
      send
        .mockResolvedValueOnce(Response.json({}, { status: 401 }))
        .mockReturnValueOnce(response.promise);
      void session.getAccount();
    }
    await vi.advanceTimersByTimeAsync(10);
    expect(String(send.mock.lastCall?.[0])).toContain("summary?refresh=true");
    storage.set("auth.sync", "another");
    response.resolve(Response.json(signedInPayload()));
    await vi.advanceTimersByTimeAsync(10);
    expect(session.snapshot().account.state).not.toBe("signed-in");
    expect(storage.get("auth.sync")).toBe("another");
    session.dispose();
  },
);

it("defers Game One Tap after an offline refresh until a confirmed guest read", async () => {
  const { session, send } = guest();
  autoLoadIframes(() => send.mockRejectedValueOnce(new TypeError()));
  await session.getAccount();
  await vi.advanceTimersByTimeAsync(2100);
  expect(send).toHaveBeenCalledTimes(2);
  expect((await session.getAccount(true)).state).toBe("signed-out");
  await vi.advanceTimersByTimeAsync(2100);
  expect(send.mock.lastCall?.[0]).toBe("/auth/one-tap/challenge");
  session.dispose();
});

function popupBus() {
  const bus = new EventTarget();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      addEventListener = bus.addEventListener.bind(bus);
      close() {}
    },
  );
  return (data: unknown) => bus.dispatchEvent(new MessageEvent("message", { data }));
}

it("keeps a disconnected Game popup busy during account verification", async () => {
  const f = await popupGuest();
  const broadcast = popupBus();
  const result = f.start();
  Object.defineProperty(f.child, "closed", { value: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(450);
  broadcast({ ...f.signal(), attemptId: "another" });
  expect(f.send).toHaveBeenCalledOnce();
  const summary = Promise.withResolvers<Response>();
  f.send.mockReturnValueOnce(summary.promise);
  broadcast(f.signal());
  expect(await f.start()).toMatchObject({ ok: false, error: { code: "BUSY" } });
  await vi.advanceTimersByTimeAsync(1000);
  summary.resolve(Response.json(signedInPayload()));
  expect(await result).toMatchObject({ ok: true, data: { started: true } });
  expect(f.session.intents.read()?.intent).toEqual(like);
});

it("accepts a late Game broadcast after a disconnected popup briefly returns focus", async () => {
  const f = await popupGuest();
  const broadcast = popupBus();
  const pending = f.start();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  Object.defineProperty(f.child, "closed", { value: true });
  await vi.advanceTimersByTimeAsync(1200);
  focus.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(900);
  focus.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(3000);
  f.send.mockResolvedValueOnce(Response.json(signedInPayload()));
  broadcast(f.signal());
  expect(await pending).toMatchObject({ ok: true, data: { started: true } });
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.session.intents.read()?.intent).toEqual(like);
});

it("replaces a disconnected Game popup on retry and ignores the previous attempt", async () => {
  const f = await popupGuest();
  const broadcast = popupBus();
  const first = f.start();
  const stale = f.signal();
  Object.defineProperty(f.child, "closed", { value: true });
  f.open.mockReturnValue({ closed: false, close() {} } as Window);
  const second = f.start();
  expect(await first).toMatchObject({ ok: false, error: { code: "USER_DENIED" } });
  expect(await f.start()).toMatchObject({ ok: false, error: { code: "BUSY" } });
  broadcast(stale);
  expect(f.send).toHaveBeenCalledOnce();
  f.send.mockResolvedValueOnce(Response.json(signedInPayload()));
  broadcast(f.signal());
  expect(await second).toMatchObject({ ok: true, data: { started: true } });
  expect(f.send).toHaveBeenCalledTimes(2);
});
