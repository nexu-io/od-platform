import { publicGameRequest } from "../../../../registry/game-guest.ts";
import type { SessionView } from "./session-types.ts";
import {
  studioOrigin,
  studioTestOrigin,
  studioLegacyTestOrigin,
  studioGame,
  within,
} from "../../../../registry/studio.ts";
import {
  productionOrigin,
  productionStudio,
  productionGameShell,
} from "../../../../registry/production-site.ts";
import { isInAppPath, type SessionAccount } from "@opendesignai/contracts";
import { prepareRequest, type DocumentTransport } from "../../../../registry/release.ts";
import {
  gameBillingPath,
  gameStudioPath,
  ogsdBase,
  dualGamePath,
  ogsdApi,
  ogsdDual,
  ogsdOrigin,
  overlayOrigin,
} from "../../../../registry/ogsd-game.ts";
import { studioDocumentPath } from "../routing/studio-path.ts";
import { motionReturn } from "./mounted-session.ts";
import { shellAssetBase } from "../registry.ts";
import { changeKey, pending, optOut, switchKey, switchRemaining } from "./startup-session.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { SessionChange } from "./sync.ts";
import type { createSession } from "./session.ts";

function studioGameDocument() {
  return (
    shellAssetBase === studioGame.shellAssetPrefix &&
    (globalThis.location?.origin === studioOrigin ||
      studioTestOrigin(globalThis.location?.origin)) &&
    studioDocumentPath(location.pathname, studioGame.mountBase)
  );
}

export function independentGame(legacyTest = false) {
  return (
    studioGameDocument() ||
    globalThis.location?.origin === productionOrigin ||
    ((globalThis.location?.origin === overlayOrigin ||
      (legacyTest && globalThis.location?.origin === studioLegacyTestOrigin)) &&
      shellAssetBase === productionGameShell)
  );
}

export function gameReturn(destination: string, legacyTest = false) {
  if (studioGameDocument()) return motionReturn(destination, studioGame);
  if (!isInAppPath(destination)) return ogsdBase;
  const path = destination.split(/[?#]/u, 1)[0] ?? "";
  if (!independentGame(legacyTest)) return gameStudioPath(path) ? destination : ogsdBase;
  if (
    !productionStudio(path) ||
    path === productionGameShell ||
    path.startsWith(productionGameShell + "/") ||
    /%(?:2e|2f|5c|25(?=[\da-f]{2})|00|0a|0d)/iu.test(path)
  )
    return ogsdBase;
  return destination;
}

export function gameSwitchDelay() {
  return switchRemaining(browserStorage("local"));
}

export function gameLoginSuppressed() {
  const store = browserStorage("local");
  return store.getItem(optOut) === "1" || !!store.getItem(pending) || switchRemaining(store) > 0;
}

export function notifyGameChange(change: SessionChange) {
  const store = browserStorage("local");
  if (change === "logout") store.setItem(optOut, "1");
  if (change === "login") store.removeItem(optOut);
  store.removeItem("om:swr:v1:private-scope");
  store.setItem(
    changeKey,
    JSON.stringify({ revision: crypto.randomUUID(), signedOut: change === "logout" }),
  );
}

export function gameGuest(account: SessionAccount, pair: SessionView["pair"]) {
  return account.state === "signed-out" && (!pair || pair === "game_signed_out");
}

export function bindGameDocument(
  session: ReturnType<typeof createSession>,
  doc: Document & DocumentTransport,
  paired = true,
  studio = false,
) {
  let scope: string | undefined;
  let blocked = false;
  let lifetime = new AbortController();
  function invalidate() {
    if (blocked || (studio && session.recheckPendingLogout())) return;
    blocked = true;
    lifetime.abort();
    session.dispose();
    location.reload();
  }
  session.subscribe(() => {
    const { loading, account, guestLogin, pair } = session.snapshot();
    if (studio) {
      const next =
        !loading && (gameGuest(account, pair) || (!pair && account.state === "signed-in"))
          ? owner(account)
          : undefined;
      if (scope !== undefined && scope !== next) {
        lifetime.abort();
        lifetime = new AbortController();
      }
      scope = next;
      return;
    }
    if (loading || blocked || account.state === "unavailable") return;
    const next = owner(account);
    if (scope !== undefined && scope !== next && !guestLogin) invalidate();
    scope = next;
  });
  window.addEventListener("storage", (event) => {
    if (
      event.key === changeKey ||
      event.key === switchKey ||
      event.key === pending ||
      event.key === optOut ||
      event.key === null
    )
      invalidate();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) invalidate();
  });
  doc[prepareRequest] = (input, init) => {
    const source = input instanceof Request ? input : undefined;
    const url = new URL(source?.url ?? String(input), doc.baseURI);
    const api = studio ? studioGame.serviceBase : ogsdApi;
    if (
      url.origin !==
      (studio ||
      [productionOrigin, overlayOrigin].includes(location.origin) ||
      (session.studioLegacyTest && location.origin === studioLegacyTestOrigin)
        ? location.origin
        : ogsdOrigin)
    )
      return;
    const method = (init?.method ?? source?.method ?? "GET").toUpperCase();
    if (
      method === "GET" &&
      /^\/cloud-api\/games\/locales\/[a-f0-9]{64}\.json$/u.test(url.pathname) &&
      !url.search
    ) {
      url.pathname = api + url.pathname.slice("/cloud-api".length);
      return [url, { ...init, credentials: "omit", redirect: "error" }];
    }
    if (
      !url.pathname.startsWith(api + "/") ||
      (studio && within(url.pathname, studioGame.services.auth))
    )
      return;
    const local = ogsdApi + url.pathname.slice(api.length);
    const dual = dualGamePath(local);
    if (
      dual &&
      !paired &&
      (method !== "GET" || local !== gameBillingPath || !independentGame(session.studioLegacyTest))
    )
      throw new DOMException("Paired session unavailable", "AbortError");
    const read = !dual && ["GET", "HEAD"].includes(method);
    if (read && (!studio || local === ogsdApi + "/account/summary")) return;
    const { account, loading, pair } = session.snapshot();
    if (blocked || loading || scope !== owner(account))
      throw new DOMException("Session changed", "AbortError");
    const signal = init?.signal ?? source?.signal;
    const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    if (studio && gameGuest(account, pair)) {
      const path = url.pathname.slice(api.length);
      const locale =
        method === "GET" && !url.search && /^\/games\/locales\/[a-f0-9]{64}\.json$/u.test(path);
      if (!locale && !publicGameRequest(method, "/cloud-api" + path, url.searchParams))
        throw new DOMException("Game account required", "AbortError");
      return [input, { ...init, signal: active, credentials: "omit", redirect: "error" }];
    }
    if (!account.user || !account.workspace)
      throw new DOMException("Session changed", "AbortError");
    if (read) return [input, { ...init, signal: active }];
    const headers = new Headers(init?.headers ?? source?.headers);
    headers.set("x-od-game-user", encodeURIComponent(account.user.id));
    headers.set("x-od-game-workspace", encodeURIComponent(account.workspace.id));
    if (dual && paired) url.pathname = ogsdDual + url.pathname;
    return [
      dual ? (source ? new Request(url, source) : url) : input,
      {
        ...init,
        headers,
        signal: active,
        redirect: "error",
      },
    ];
  };
}

function owner(account: SessionAccount) {
  return JSON.stringify([account.user?.id, account.workspace?.id]);
}
