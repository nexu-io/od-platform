import { setTimeout as delay } from "node:timers/promises";
import { isIP } from "node:net";
import { fixedGame, readTestGame } from "./game-mount.ts";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import session from "../../../registry/game-session.json" with { type: "json" };
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { isRecord, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { GatewayOptions } from "./app.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { gameFileHeaders, gameFileResponse } from "./game-files.ts";
import { gameInput } from "./game-oidc-input.ts";
import { browserSessions } from "./game-oidc-cookies.ts";
import { gameResponse, gameTarget } from "./game-oidc-routes.ts";
import { sessionName, testHost } from "./game-session-motion.ts";
import { gameOrigin, trustedTransport } from "./game-session-request.ts";
import { boundedJson, failure, ownerMismatch } from "./game-session-response.ts";
import { noteProxyTarget, noteUpstreamResponse } from "./request-observation.ts";
import { isDesignTestHost } from "./design-test.ts";

const publicReads = new Set([
  "/cloud-api/games",
  "/cloud-api/games/external-feed",
  "/cloud-api/games/runtime-config",
  "/cloud-api/games/market-trends",
  "/cloud-api/games/trend-board",
  "/cloud-api/games/community-feed",
  "/cloud-api/games/search",
  "/cloud-api/games/interactions",
  "/cloud-api/agent-runtimes",
]);

export function oidcIdentity(value: unknown) {
  if (!isRecord(value) || typeof value.authenticated !== "boolean") return failure(503);
  if (!value.authenticated) return failure(401);
  if (
    value.authMode !== "oidc" ||
    value.authMethod !== "session_cookie" ||
    !isRecord(value.user) ||
    !Array.isArray(value.workspaces) ||
    typeof value.activeWorkspaceId !== "string" ||
    !value.activeWorkspaceId.trim()
  )
    return;
  const matches = value.workspaces.filter(
    (item: unknown) => isRecord(item) && item.id === value.activeWorkspaceId,
  );
  const account = value.user.appUserId;
  const active: unknown = matches[0];
  if (matches.length !== 1 || !isRecord(active)) return;
  const workspace = active.externalWorkspaceId;
  if (
    typeof account !== "string" ||
    !account.trim() ||
    typeof workspace !== "string" ||
    !workspace.trim()
  )
    return;
  return { account, workspace, value };
}

export function upstreamHeaders(cookie: string, input?: Headers, host = testHost) {
  const headers = new Headers({
    host,
    "x-forwarded-host": host,
    "x-forwarded-proto": "https",
    accept: "application/json",
  });
  if (cookie) headers.set("cookie", cookie);
  for (const name of [
    "content-type",
    "origin",
    "sec-fetch-site",
    "accept",
    "last-event-id",
    "if-match",
  ]) {
    const value = input?.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

type Send = typeof fetchWithHost;
export async function lookupIdentity(send: Send, request: Request) {
  const response = await send(request);
  if (request.method !== "GET" || response.status < 500) return response;
  void response.body?.cancel().catch(() => undefined);
  await delay(100, undefined, { signal: request.signal });
  return send(request);
}

export async function readIdentity(
  send: Send,
  service: string,
  cookie: string,
  signal: AbortSignal,
  host = testHost,
) {
  const response = await send(
    new Request(service + "/auth/me", {
      headers: upstreamHeaders(cookie, undefined, host),
      signal,
      redirect: "manual",
    }),
  );
  if (response.status !== 200) {
    await response.body?.cancel();
    return failure([401, 403].includes(response.status) ? response.status : 503);
  }
  return oidcIdentity(await boundedJson(response, 65536)) ?? failure(403);
}

async function verifyOwner(
  send: Send,
  upstream: string,
  cookies: { game: string; motion: string },
  signal: AbortSignal,
) {
  const [game, motion] = await Promise.all([
    readIdentity(send, upstream, cookies.game, signal),
    readIdentity(send, session.motionService, cookies.motion, signal),
  ]);
  if (motion instanceof Response) return motion;
  if (game instanceof Response) return game;
  if (game.account !== motion.account) return ownerMismatch("account_mismatch");
  if (game.workspace !== motion.workspace) return ownerMismatch("workspace_mismatch");
  return game.value;
}

function publicTemplate(target: string, query: URLSearchParams) {
  if (!/^\/cloud-api\/games\/[\w~-]+\/(?:card|preview-url)$/u.test(target)) return false;
  const pin = query.get("templatePublicationId");
  if (pin !== null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(pin)) return false;
  const card = target.endsWith("/card");
  const allowed = card
    ? ["templatePublicationId", "details"]
    : ["templatePublicationId", "kind", "warm", "rev", "revision"];
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) return false;
  }
  if (card) return !query.has("details") || query.get("details") === "play";
  return query.get("kind") === "template" || (pin !== null && !query.has("kind"));
}

export function allowsGuest(
  method: string,
  target: string,
  cookies: { hasGame: boolean; hasMotion: boolean },
  query: URLSearchParams,
) {
  if (method === "GET" && target === "/api/health/ready") return true;
  if (cookies.hasGame || cookies.hasMotion) return false;
  return method === "GET"
    ? publicReads.has(target) || publicTemplate(target, query)
    : method === "POST" &&
        (target === "/cloud-api/games/random-trial" ||
          /^\/cloud-api\/games\/[\w~-]+\/play$/u.test(target));
}

function gameCountry(
  incoming: HttpBindings["incoming"] | undefined,
  trusted: GatewayOptions["gameCloudflare"],
) {
  if (!incoming || !trusted || ("encrypted" in incoming.socket && incoming.socket.encrypted))
    return;
  const fields = incoming.headersDistinct;
  const chain = fields["x-forwarded-for"];
  const countries = fields["cf-ipcountry"];
  if (chain?.length !== 1 || countries?.length !== 1) return;
  // The fixed Test ALB appends its direct peer after any caller-supplied entries.
  const edge = chain[0]?.split(",").at(-1)?.trim();
  if (!edge || !isIP(edge) || !trusted.check(edge, isIP(edge) === 6 ? "ipv6" : "ipv4")) return;
  return countries[0]?.toUpperCase();
}

async function relay(
  request: Request,
  upstream: string,
  send: Send,
  timeout: number,
  country: string | undefined,
  storage: string | undefined,
) {
  const { method, headers } = request;
  const url = new URL(request.url);
  const operation = gameTarget(url, method, headers.get("sec-fetch-dest"));
  const target = typeof operation === "string" ? operation : operation?.target;
  const file = typeof operation === "string" ? undefined : operation;
  if (!target || !isDesignTestHost(request)) return failure(404);
  if (headers.has("x-od-game-assertion") || headers.has("content-encoding")) return failure(400);
  const auth = target.startsWith("/auth/");
  const needsOwner = !auth || target === "/auth/me" || target === "/auth/session";
  const locale = target.startsWith("/cloud-api/games/locales/");
  const write = method !== "GET" && method !== "HEAD";
  if (!locale && (needsOwner || write)) {
    const origin = headers.get("origin");
    const site = headers.get("sec-fetch-site");
    if ((write || origin !== null) && origin !== gameOrigin) return failure(403);
    if (site !== null && site !== "same-origin") return failure(403);
  }
  const cookies = browserSessions(locale ? new Headers() : headers, auth, needsOwner);
  if (!cookies) return failure(400);
  const anonymous =
    locale ||
    (file?.guest && !cookies.hasGame && !cookies.hasMotion) ||
    allowsGuest(method, target, cookies, url.searchParams);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeout);
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  try {
    if (needsOwner && !anonymous) {
      if (!cookies.hasMotion || !cookies.hasGame) return failure(401);
      const owner = await verifyOwner(send, upstream, cookies, signal).catch(() => {
        deadline.abort();
        return failure(503);
      });
      if (owner instanceof Response) return owner;
      if (target === "/auth/me")
        return Response.json(owner, { headers: { "cache-control": "private, no-store" } });
    }
    const body = await gameInput(target, request, signal);
    if (body instanceof Response) return body;
    const forwarded = upstreamHeaders(anonymous ? "" : cookies.game, locale ? undefined : headers);
    if (file) gameFileHeaders(headers, forwarded);
    if (target === "/cloud-api/games/runtime-config" && country && /^[A-Z]{2}$/u.test(country))
      forwarded.set("cf-ipcountry", country);
    const outbound = new Request(upstream + target + url.search, {
      method,
      signal,
      redirect: "manual",
      headers: forwarded,
      ...(body && { body, duplex: "half" }),
    });
    if (file) return await gameFileResponse(send, outbound, file.type, storage);
    const result = await send(outbound);
    return await gameResponse(result, target, anonymous ? url.searchParams : undefined);
  } catch {
    return failure(deadline.signal.aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

type GameContext = Context<{ Bindings: HttpBindings }>;

function ingressError(c: GameContext) {
  const incoming = c.env?.incoming;
  if (
    incoming &&
    (!trustedTransport(incoming, c.req.raw) ||
      incoming.headersDistinct.host?.[0] !== testHost ||
      ["host", "cookie", "origin", "sec-fetch-site", "x-forwarded-proto"].some(
        (key) => (incoming.headersDistinct[key]?.length ?? 0) > 1,
      ))
  )
    return failure(403);
  const rawPath = incoming?.url?.split("?", 1)[0];
  if (rawPath && rawPath !== new URL(c.req.url).pathname) return failure(404);
}

export function readFixedCatalogue(c: GameContext, service: string, send: Send, timeout: number) {
  const error = ingressError(c);
  if (error) return error;
  if (!isDesignTestHost(c.req.raw)) return failure(404);
  if (c.req.header("x-od-game-assertion") !== undefined) return failure(400);
  return readTestGame(
    c.req.raw,
    send,
    timeout,
    {
      start: () => noteProxyTarget(c, GAME_PRODUCT),
      finish: (result) => noteUpstreamResponse(c, result),
    },
    { service, headers: upstreamHeaders("") },
  );
}

export function gameOidc(options: GatewayOptions, timeout: number) {
  const { registry } = options;
  const service = (name: string) =>
    registry.products.find((entry) => entry.name === name)?.serviceUrl;
  const upstream = service(GAME_PRODUCT);
  if (upstream !== fixedGame) return;
  if (
    options.deployment !== "test" ||
    !registry.gameTestPartition ||
    !registry.appDelivery?.includes(GAME_PRODUCT) ||
    options.gameSigning ||
    service(MOTION_PRODUCT) !== session.motionService ||
    registry.sharedSessionCookies?.motion !== sessionName
  )
    throw new Error("Game OIDC requires unsigned fixed Test delivery and Motion");
  return async (c: GameContext) => {
    const error = ingressError(c);
    if (error) return error;
    noteProxyTarget(c, GAME_PRODUCT);

    const result = await relay(
      c.req.raw,
      upstream,
      options.fetch ?? fetchWithHost,
      timeout,
      gameCountry(c.env?.incoming, options.gameCloudflare),
      options.shellHeaders?.gameStorageOrigin,
    );
    noteUpstreamResponse(c, result);
    return result;
  };
}
