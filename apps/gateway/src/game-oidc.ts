import { fixedGame } from "./game-mount.ts";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import session from "../../../registry/game-session.json" with { type: "json" };
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { isRecord, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { GatewayOptions } from "./app.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { browserSessions } from "./game-oidc-cookies.ts";
import { gameResponse, gameTarget } from "./game-oidc-routes.ts";
import { sessionName, testHost } from "./game-session-motion.ts";
import { gameOrigin, trustedTransport } from "./game-session-request.ts";
import { boundedJson, failure } from "./game-session-response.ts";
import { noteProxyTarget, noteUpstreamResponse } from "./request-observation.ts";
import { isDesignTestHost } from "./design-test.ts";

const publicReads = new Set([
  "/cloud-api/games",
  "/cloud-api/games/external-feed",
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

function upstreamHeaders(cookie: string, input?: Headers) {
  const headers = new Headers({
    host: testHost,
    "x-forwarded-host": testHost,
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
async function readIdentity(send: Send, service: string, cookie: string, signal: AbortSignal) {
  const response = await send(
    new Request(service + "/auth/me", {
      headers: upstreamHeaders(cookie),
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
  if (game.account !== motion.account || game.workspace !== motion.workspace) return failure(403);
  return game.value;
}

function anonymousRead(
  method: string,
  target: string,
  cookies: { hasGame: boolean; hasMotion: boolean },
) {
  return (
    method === "GET" &&
    (target === "/api/health/ready" ||
      (publicReads.has(target) && !cookies.hasGame && !cookies.hasMotion))
  );
}

async function relay(request: Request, upstream: string, send: Send, timeout: number) {
  const { method, headers } = request;
  const url = new URL(request.url);
  const target = gameTarget(url, method);
  if (!target || !isDesignTestHost(request)) return failure(404);
  if (headers.has("x-od-game-assertion") || headers.has("content-encoding")) return failure(400);
  const auth = target.startsWith("/auth/");
  const needsOwner = !auth || target === "/auth/me" || target === "/auth/session";
  if (needsOwner || method !== "GET") {
    const origin = headers.get("origin");
    const site = headers.get("sec-fetch-site");
    if ((method !== "GET" || origin !== null) && origin !== gameOrigin) return failure(403);
    if (site !== null && site !== "same-origin") return failure(403);
  }
  const cookies = browserSessions(headers, auth, needsOwner);
  if (!cookies) return failure(400);
  const anonymous = anonymousRead(method, target, cookies);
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
    const result = await send(
      new Request(upstream + target + url.search, {
        method,
        signal,
        redirect: "manual",
        headers: upstreamHeaders(anonymous ? "" : cookies.game, headers),
        ...(request.body && { body: request.body, duplex: "half" }),
      }),
    );
    return await gameResponse(result, target);
  } catch {
    return failure(deadline.signal.aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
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
  return async (c: Context<{ Bindings: HttpBindings }>) => {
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
    noteProxyTarget(c, GAME_PRODUCT);
    const result = await relay(c.req.raw, upstream, options.fetch ?? fetchWithHost, timeout);
    noteUpstreamResponse(c, result);
    return result;
  };
}
