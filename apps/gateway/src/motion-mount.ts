import { gameStudioPath, ogsdApi, ogsdDual } from "../../../registry/ogsd-game.ts";
import { observeMount } from "./request-observation.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import type { HttpBindings } from "@hono/node-server";
import { laneCookies, copyLaneCookies, scopedCookie } from "./lane-cookies.ts";
import { failure } from "./game-session-response.ts";
import { invalidServicePath, laneSession, publicAsset, publicService } from "./lane-session.ts";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { OFREP_BULK_PATH } from "../../../registry/feature-protocol.ts";
import { STATISTICS_CONSENT_COOKIE } from "../../../registry/statistics-consent.ts";
import { reservedVisitorCookie } from "./visitor-consent.ts";
import type { PublishedRegistry } from "./registry.ts";
import type { readMotionMount } from "./env.ts";

export type MotionMount = NonNullable<ReturnType<typeof readMotionMount>> & { production?: true };
type GatewayEnv = { Bindings: HttpBindings };
type Gateway = Hono<GatewayEnv>;

function under(path: string, base: string) {
  return path === base || path.startsWith(base + "/");
}

export function mountRegistry(registry: PublishedRegistry, mount: MotionMount) {
  const { servicePrefix, shellAssetPrefix, mountBase, exitOrigin } = mount;
  registry.defaultLocale ??= "zh-CN";
  Object.assign(registry, {
    servicePrefix,
    shellAssetPrefix,
    mountBase,
    exitOrigin,
    serviceBase: servicePrefix,
  });
  registry.services = {
    ...registry.services,
    product: servicePrefix + "/motion-api",
    auth: servicePrefix + "/auth",
  };
}

export function motionServicePath(path: string, { servicePrefix }: MotionMount) {
  if (under(path, servicePrefix)) return path.slice(servicePrefix.length) || "/";
  if (
    path === "/.well-known/oauth-authorization-server" + servicePrefix ||
    path === "/.well-known/oauth-protected-resource" + servicePrefix + "/mcp"
  )
    return path;
}

const browserPrefix = "__Secure-od-motion-";
const internalPrefix = "__Host-od-";

function mountRequestCookies(headers: Headers) {
  const raw = headers.get("cookie");
  if (!raw) return;
  const pairs: string[] = [];
  const motion = laneCookies(headers, true);
  if (motion?.all) pairs.push(motion.all);
  for (const part of raw.split(";")) {
    const pair = part.trim();
    if (!pair.includes("=")) continue;

    if (!pair.startsWith(browserPrefix)) continue;
    const internal = internalPrefix + pair.slice(browserPrefix.length);
    const name = internal.split("=", 1)[0] ?? "";
    if (reservedVisitorCookie(name) || name === STATISTICS_CONSENT_COOKIE) pairs.push(internal);
  }
  if (pairs.length) headers.set("cookie", pairs.join("; "));
  else headers.delete("cookie");
}

function mountResponseCookies(
  headers: Headers,
  base: string,
  service: string | undefined,
  method: string,
) {
  if (!headers.has("set-cookie")) return;
  const original = new Headers(headers);
  headers.delete("set-cookie");
  if (service) {
    if (!publicService(service, method)) copyLaneCookies(original, headers, base, false);
    return;
  }
  for (const cookie of original.getSetCookie()) {
    const name = cookie.split("=", 1)[0] ?? "";
    if (reservedVisitorCookie(name) || name === STATISTICS_CONSENT_COOKIE)
      headers.append(
        "set-cookie",
        scopedCookie(cookie.replace(/^__Host-od-/u, browserPrefix), base),
      );
  }
}

function safeLogin(url: URL, mount: MotionMount) {
  if (url.searchParams.getAll("prompt").includes("none")) {
    url.searchParams.set("returnTo", mount.servicePrefix + "/auth/silent-complete");
    return;
  }
  const values = url.searchParams.getAll("returnTo");
  const value = values[0] ?? "";
  const path = value.split(/[?#]/u, 1)[0] ?? "";
  const target = URL.parse(value, mount.exitOrigin);
  if (
    values.length === 1 &&
    target &&
    target.origin === mount.exitOrigin &&
    path === target.pathname &&
    !/[\\\p{Cc}]/u.test(value) &&
    !/%(?:25|2e|2f|5c|0a|0d)/iu.test(path) &&
    ((under(path, mount.mountBase) &&
      !under(path, mount.shellAssetPrefix) &&
      !under(path, mount.servicePrefix)) ||
      value === mount.servicePrefix + "/auth/silent-complete" ||
      path === mount.servicePrefix + "/oauth/authorize")
  )
    return;
  url.searchParams.set("returnTo", mount.mountBase);
}

function sessionRoute(path: string, mount: MotionMount) {
  if (path === mount.shellAssetPrefix + "/session" || path === mount.shellAssetPrefix + "/logout")
    return path.slice(mount.shellAssetPrefix.length);
}

function allowedMediaRedirect(response: Response, mount: MotionMount) {
  if (response.status !== 302 || !mount.motionMediaOrigins?.length) return false;
  const location = response.headers.get("location");
  if (!location || !/^https:\/\/[^/?#@]+\//iu.test(location) || /[\\,\s#]/u.test(location))
    return false;
  const url = URL.parse(location);
  return !!url && url.protocol === "https:" && mount.motionMediaOrigins.includes(url.origin);
}

export function mountedService(
  mount: MotionMount,
  motionService: string,
  send: ((request: Request) => Promise<Response>) | undefined,
  forward: (c: Context<GatewayEnv>) => Promise<Response>,
): MiddlewareHandler<GatewayEnv> {
  const upstream = send ?? fetchWithHost;
  const session = laneSession(mount, motionService);
  return async (c, next) => {
    const path = new URL(c.req.url).pathname;
    const service = motionServicePath(path, mount);
    const local = sessionRoute(path, mount);
    if (!service && !local) return next();
    const trace = observeMount(c, service, local);
    const result = await session(
      c.req.raw,
      service,
      local ?? "",
      trace ? (request) => trace.probe(request, mount.gameService, upstream) : upstream,
    );
    trace?.finishGate();
    if (result && typeof result !== "string") {
      result.headers.set("X-Content-Type-Options", "nosniff");
      result.headers.set("X-Frame-Options", "DENY");
      result.headers.set("Referrer-Policy", "no-referrer");
      return result;
    }
    const response = await (trace ? trace.forward(c.req.raw, () => forward(c)) : forward(c));
    if (
      result &&
      ((response.status >= 300 && response.status < 400) || response.headers.has("location")) &&
      !(result === "guest-media" && allowedMediaRedirect(response, mount))
    ) {
      await response.body?.cancel();
      return failure(502);
    }
    if (result === "guest-media") response.headers.delete("set-cookie");
    if (
      (result === "guest-media" && response.status === 302) ||
      (mount.production &&
        (!service ||
          !publicAsset(service, c.req.method) ||
          response.headers.has("set-cookie") ||
          response.status >= 400))
    )
      response.headers.set("Cache-Control", "private, no-store");
    mountResponseCookies(response.headers, mount.mountBase, service, c.req.method);
    return response;
  };
}

export function mountedGateway(app: Gateway, mount: MotionMount): Gateway {
  const gateway: Gateway = new Hono();
  gateway.all("*", async (c) => {
    const url = new URL(c.req.url);
    const path = url.pathname;
    let request = c.req.raw;
    const service = motionServicePath(path, mount);
    const rawPath = c.env?.incoming?.url?.split("?", 1)[0];
    if (rawPath && rawPath !== path && (service || under(rawPath, mount.servicePrefix)))
      return c.notFound();
    if (
      mount.ogsdGame &&
      (gameStudioPath(path) ||
        path.startsWith(ogsdApi + "/") ||
        path.startsWith(ogsdDual + ogsdApi + "/"))
    ) {
      if (url.host !== new URL(mount.exitOrigin).host || (rawPath && rawPath !== path))
        return c.notFound();
      return app.fetch(request, c.env);
    }
    if (service) {
      const invalid = invalidServicePath(service);
      if (invalid) return invalid;
      if (service === "/auth/login" && request.method === "GET") {
        safeLogin(url, mount);
        request = new Request(url, request);
      }
      return app.fetch(request, c.env);
    }
    if (sessionRoute(path, mount)) return app.fetch(request, c.env);
    const local = path.slice(mount.shellAssetPrefix.length);
    if (under(path, mount.shellAssetPrefix)) {
      if (
        !local.startsWith("/assets/") &&
        !local.startsWith("/__od/") &&
        local !== OFREP_BULK_PATH &&
        local !== "/healthz" &&
        local !== "/readyz"
      )
        return c.notFound();
      url.pathname = local;
      if (url.host === new URL(mount.exitOrigin).host) url.protocol = "https:";
      request = new Request(url, request);
    } else if (!under(path, mount.mountBase)) {
      return c.notFound();
    }
    mountRequestCookies(request.headers);
    const response = await app.fetch(request, c.env);
    mountResponseCookies(response.headers, mount.mountBase, service, request.method);
    return response;
  });
  return gateway;
}

export function mountLocation(headers: Headers, target: URL, mount: MotionMount) {
  const location = headers.get("location");
  if (!location || location.startsWith("//")) return;
  const redirect = URL.parse(location, target);
  if (!redirect || (redirect.origin !== target.origin && redirect.origin !== mount.exitOrigin))
    return;
  const path = redirect.pathname;
  if (under(path, mount.mountBase) || motionServicePath(path, mount)) return;
  if (
    !/^\/(?:api|motion-api|auth|mcp|oauth|connect|mcp-ui|install\.md|design-system|web|editor-assets|guide-assets|icons\/timeline|__hyperframes_config|preview-browser-export\.js|favicon\.\w+)(?:\/|$)/u.test(
      path,
    )
  )
    return;
  headers.set("location", mount.servicePrefix + path + redirect.search + redirect.hash);
}
