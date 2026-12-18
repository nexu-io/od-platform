import { createHash, randomUUID } from "node:crypto";
import { signingKey, inWindow, assertion } from "./product-assertion.ts";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import { getPath } from "hono/utils/url";
import session from "../../../registry/game-session.json" with { type: "json" };
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { GatewayOptions } from "./app.ts";
import { GAME_TEST_SERVICE, readTestGame } from "./game-mount.ts";
import { sessionName, validateMotion } from "./game-session-motion.ts";
import { admission, gameBody, gameOrigin } from "./game-session-request.ts";
import { failure, gameResult } from "./game-session-response.ts";
import { noteProxyTarget, noteUpstreamResponse } from "./request-observation.ts";
import { fetchWithHost } from "./fetch-with-host.ts";

function signer({ gameSigning, designIssuer, registry, deployment }: GatewayOptions) {
  if (!gameSigning) return;
  const service = (name: string) => registry.products.find((p) => p.name === name)?.serviceUrl;
  if (
    deployment !== "test" ||
    registry.gameTestPartition !== "game-mount-1214" ||
    !registry.appDelivery?.includes(GAME_PRODUCT) ||
    service(GAME_PRODUCT) !== GAME_TEST_SERVICE ||
    service(MOTION_PRODUCT) !== session.motionService ||
    registry.sharedSessionCookies?.[MOTION_PRODUCT] !== sessionName
  )
    throw new Error("Invalid fixed Test Game signing configuration");
  const config = signingKey(gameSigning, "fixed Test Game");
  if (designIssuer?.fingerprint === config.fingerprint)
    throw new Error("Design signing requires an independent key");
  return config;
}

export function gamePath(request: Request, options?: { env?: HttpBindings }) {
  const raw = options?.env?.incoming?.url;
  if (raw && /^\/api\/game(?:[/?]|$)/u.test(raw)) return "/api/game/session";
  return getPath(request);
}

type GatewayContext = Context<{ Bindings: HttpBindings }>;
const now = () => Math.floor(Date.now() / 1000);

export function mountedGame(options: GatewayOptions, timeout: number) {
  const config = signer(options);
  const upstream = options.fetch ?? fetch;
  const motion = options.fetch ?? fetchWithHost;
  return async (c: GatewayContext) => {
    const request = c.req.raw;
    const incoming = c.env?.incoming;
    const observe = {
      start: () => noteProxyTarget(c, GAME_PRODUCT),
      finish: (result: Response | null) => noteUpstreamResponse(c, result),
    };
    if (request.headers.has("x-od-game-assertion")) return failure(400);
    if (!config) return readTestGame(request, upstream, timeout, observe);
    const route = admission(incoming, request);
    if (route instanceof Response) return route;
    if (route.public) {
      const empty = await gameBody(incoming, false, "");
      if (empty instanceof Response) return empty;
      return readTestGame(request, upstream, timeout, observe);
    }
    if (!inWindow(config, now())) return failure(401);
    const { method, target, write, cookie } = route;
    const bytes = await gameBody(incoming, write, target);
    if (bytes instanceof Response) return bytes;
    const identity = await validateMotion(cookie, write, request.signal, motion);
    if (identity instanceof Response) return identity;
    const iat = now();
    if (!inWindow(config, iat)) return failure(401);
    const origin = write ? gameOrigin : "";
    const token = assertion(config, "od-game-test+jwt", {
      iss: session.issuer,
      aud: session.audience,
      ...identity,
      iat,
      exp: iat + 30,
      jti: randomUUID(),
      method,
      target,
      origin,
      body: createHash("sha256").update(bytes).digest("base64url"),
    });
    if (token.length > 4096) return failure(400);
    const deadline = AbortSignal.timeout(timeout);
    const signal = AbortSignal.any([request.signal, deadline]);
    observe.start();
    try {
      const response = await upstream(
        new Request(GAME_TEST_SERVICE + target, {
          signal,
          redirect: "manual",
          method,
          headers: {
            accept: "application/json",
            "X-OD-Game-Assertion": token,
            ...(write && { origin, "content-type": "application/json" }),
          },
          ...(write && { body: bytes }),
        }),
      );
      observe.finish(response);
      return await gameResult(response);
    } catch {
      observe.finish(null);
      return failure(deadline.aborted ? 504 : 502);
    }
  };
}
