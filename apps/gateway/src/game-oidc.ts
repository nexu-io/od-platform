import { fixedGame } from "./game-mount.ts";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import session from "../../../registry/game-session.json" with { type: "json" };
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { GatewayOptions } from "./app.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { browserSessions } from "./game-oidc-cookies.ts";
import { gameResponse, gameTarget } from "./game-oidc-routes.ts";
import { sessionName, testHost } from "./game-session-motion.ts";
import { gameOrigin, trustedTransport } from "./game-session-request.ts";
import { failure } from "./game-session-response.ts";
import { noteProxyTarget, noteUpstreamResponse } from "./request-observation.ts";
import { isDesignTestHost } from "./design-test.ts";

const publicReads = new Set([
  "/cloud-api/games",
  "/cloud-api/games/external-feed",
  "/cloud-api/agent-runtimes",
]);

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
function anonymousRead(method: string, target: string, cookies: { game: string; motion: string }) {
  return (
    method === "GET" &&
    (target === "/api/health/ready" ||
      (publicReads.has(target) &&
        !/(?:^|; )om_(?:session|sso_session)/u.test(cookies.game + "; " + cookies.motion)))
  );
}

async function relay(request: Request, upstream: string, send: Send, timeout: number) {
  const { method, headers } = request;
  const url = new URL(request.url);
  const target = gameTarget(url, method);
  if (!target || !isDesignTestHost(request)) return failure(404);
  if (headers.has("x-od-game-assertion") || headers.has("content-encoding")) return failure(400);
  if (
    method !== "GET" &&
    (headers.get("origin") !== gameOrigin || headers.get("sec-fetch-site") === "cross-site")
  )
    return failure(403);
  const auth = target.startsWith("/auth/");
  const cookies = browserSessions(headers, auth);
  if (!cookies) return failure(400);
  const anonymous = anonymousRead(method, target, cookies);
  if (!auth && !anonymous && !cookies.game) return failure(401);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeout);
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  try {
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
        ["host", "cookie", "origin", "x-forwarded-proto"].some(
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
