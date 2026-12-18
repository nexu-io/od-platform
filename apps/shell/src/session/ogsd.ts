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
import { shellAssetBase } from "../registry.ts";
import { changeKey, pending, optOut, switchKey, switchRemaining } from "./startup-session.ts";
import { browserStorage } from "../storage/persistence.ts";
import type { SessionChange } from "./sync.ts";
import type { createSession } from "./session.ts";

export function independentGame() {
  return (
    globalThis.location?.origin === productionOrigin ||
    (globalThis.location?.origin === overlayOrigin && shellAssetBase === productionGameShell)
  );
}

export function gameReturn(destination: string) {
  if (!isInAppPath(destination)) return ogsdBase;
  const path = destination.split(/[?#]/u, 1)[0] ?? "";
  if (!independentGame()) return gameStudioPath(path) ? destination : ogsdBase;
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

export function bindGameDocument(
  session: ReturnType<typeof createSession>,
  doc: Document & DocumentTransport,
  paired = true,
) {
  let scope: string | undefined;
  let blocked = false;
  const lifetime = new AbortController();
  function invalidate() {
    if (blocked) return;
    blocked = true;
    lifetime.abort();
    session.dispose();
    location.reload();
  }
  session.subscribe(() => {
    const { loading, account, guestLogin } = session.snapshot();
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
    if (
      url.origin !==
      ([productionOrigin, overlayOrigin].includes(location.origin) ? location.origin : ogsdOrigin)
    )
      return;
    const method = (init?.method ?? source?.method ?? "GET").toUpperCase();
    if (
      method === "GET" &&
      /^\/cloud-api\/games\/locales\/[a-f0-9]{64}\.json$/u.test(url.pathname) &&
      !url.search
    ) {
      url.pathname = ogsdApi + url.pathname.slice("/cloud-api".length);
      return [url, { ...init, credentials: "omit", redirect: "error" }];
    }
    if (!url.pathname.startsWith(ogsdApi + "/")) return;
    const dual = dualGamePath(url.pathname);
    if (
      dual &&
      !paired &&
      (method !== "GET" || url.pathname !== gameBillingPath || !independentGame())
    )
      throw new DOMException("Paired session unavailable", "AbortError");
    if (!dual && ["GET", "HEAD"].includes(method)) return;
    const { account, loading } = session.snapshot();
    if (blocked || loading || !account.user || !account.workspace || scope !== owner(account))
      throw new DOMException("Session changed", "AbortError");
    const headers = new Headers(init?.headers ?? source?.headers);
    headers.set("x-od-game-user", encodeURIComponent(account.user.id));
    headers.set("x-od-game-workspace", encodeURIComponent(account.workspace.id));
    if (dual && paired) url.pathname = ogsdDual + url.pathname;
    const signal = init?.signal ?? source?.signal;
    return [
      dual ? (source ? new Request(url, source) : url) : input,
      {
        ...init,
        headers,
        signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
        redirect: "error",
      },
    ];
  };
}

function owner(account: SessionAccount) {
  return JSON.stringify([account.user?.id, account.workspace?.id]);
}
