import { createHash } from "node:crypto";
import { studioCoverBase, studioCoverPath } from "./studio-game-cover.ts";
import { gameComplete, gameSync, gameUpgrade, studioRedirects } from "./studio-redirect.ts";
import { studioTaskList } from "./studio-tasks.ts";
import { studioDestinations, studioTasks } from "../../../registry/studio-sidebar.ts";
import type { HttpBindings } from "@hono/node-server";
import { proxy } from "hono/proxy";
import { HASHED_ASSET } from "../../../registry/shell-assets.ts";
import type { Context } from "hono";
import { isInAppPath } from "@opendesignai/contracts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT, appReleasePath } from "../../../registry/motion-delivery.ts";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { OFREP_BULK_PATH, FEATURE_EVENTS_PATH } from "../../../registry/feature-protocol.ts";
import { CAMPAIGNS_PATH } from "../../../registry/campaign-schema.ts";
import { ogsdApi, ogsdBase } from "../../../registry/ogsd-game.ts";
import { motionMount } from "../../../registry/shell-mount.ts";
import {
  studioApi,
  studioAssets,
  studioGame,
  studioMotion,
  studioRoot,
  studioOrigin,
  studioHref,
  reservedMountPath,
  within,
} from "../../../registry/studio.ts";
import { testServices } from "./rehearsal.ts";
import productionServices from "../../../registry/production-services.json" with { type: "json" };
import type { GatewayOptions, createGateway } from "./app.ts";
import { clientScope } from "./client-scope.ts";
import { productionIp } from "./game-full-site.ts";
import { checkedRoute } from "./game-full-site-route.ts";
import { failure } from "./game-session-response.ts";
import { laneCookies, copyLaneCookies, scopedCookie } from "./lane-cookies.ts";
import { cookieName } from "./proxy-response.ts";
import { publicAsset, requireGameSession } from "./lane-session.ts";
import type { ProductionSite } from "./production-route.ts";
import { assetMimeType } from "./asset-headers.ts";
import { acceptsHtml } from "./shell.ts";

type Studio = NonNullable<ProductionSite["studio"]>;
type Gateway = ReturnType<typeof createGateway> | false | undefined;
type Route = {
  target: "motion" | "game" | "site";
  path: string;
  asset?: boolean;
  alias?: boolean;
  gameSession?: boolean;
};
type Services = Pick<typeof productionServices, "motion" | "service">;
const registry = "/__od/registry";
const shell = motionMount.shellAssetPrefix;
const siteApi = studioApi + "/site";
const framePolicy = "default-src 'none'; frame-ancestors 'self'";
const siteReads = [
  /^\/motion-api\/(?:projects(?:\/[\w~-]+)?|template-catalog|models(?:\/(?:status|catalog))?)\/?$/u,
  /^\/cloud-api\/games(?:\/(?:community-feed|external-feed|runtime-config))?\/?$/u,
  /^\/api\/(?:runtime\.js|template-catalog|preview-bridge\.js)\/?$/u,
  /^\/connect(?:\/(?:config|guide|integration))?\/?$/u,
  /^\/share\/(?:motion|game|design)\/[\w~-]+\/?$/u,
];
const smSiteRequests = new Set([
  "GET /cloud-api/agent-runtimes",
  "GET /motion-api/github-stars",
  "GET /motion-api/design/catalog/templates",
  "GET /motion-api/tracking",
  "POST /motion-api/tracking",
]);
const siteProducts = [
  /^(?:GET|POST) \/motion-api\/products$/u,
  /^POST \/motion-api\/products\/import$/u,
  /^(?:PUT|DELETE) \/motion-api\/products\/[A-Za-z0-9](?:[\w.-]|%3[Aa])*$/u,
];
const handoff = "/auth/legacy-handoff";
const handoffName = "om_legacy_handoff";
const handoffComplete = studioGame.services.auth + "/legacy-handoff/complete";
const editorId = /^\/editor\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\/?$/iu;
const forbiddenHeaders = [
  "x-od-game-assertion",
  "x-http-method-override",
  "x-method-override",
  "x-http-method",
];

function siteEndpoint(path: string) {
  return siteReads.some((pattern) => pattern.test(path));
}

function siteAsset(path: string) {
  const [, build, file] = /^\/([\w-][\w.-]{0,127})(\/.+)$/u.exec(path) ?? [];
  if (!build || !file || ["assets", "__od"].includes(build.toLowerCase())) return;
  if (/^\/(?:favicon\.(?:ico|svg|png)|apple-touch-icon\.png)$/u.test(file)) return file;
  if (
    /^\/(?:assets|images|fonts|icons|static|media|design-system|editor-assets|guide-assets|web)\/(?:[\w~-][\w.~()-]*\/)*[\w~-][\w.~()-]*\.(?:m?js|css|woff2?|ttf|otf|png|jpe?g|svg|webp|gif|avif|ico|mp[34]|webm|wasm)$/u.test(
      file,
    )
  )
    return file;
}

function assetResponse(path: string, response: Response) {
  if (response.status === 304) return true;
  if (!response.ok) return false;
  const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!mime) return false;
  if (/\.m?js$/u.test(path)) return mime === "text/javascript" || mime === "application/javascript";
  return mime === assetMimeType(path)?.split(";", 1)[0];
}

function gameAuth(path: string, method: string) {
  if (method === "GET" && path === gameUpgrade) return "upgrade";
  if (method === "POST" && path === "/auth/one-tap/challenge") return "challenge";
  if (
    (method === "GET" &&
      (path === gameSync ||
        path === gameComplete ||
        /^\/auth\/(?:login|callback(?:\/[\w-]+)?|silent-complete|me|session|legacy-handoff\/(?:start|complete))$/u.test(
          path,
        ))) ||
    (method === "POST" && path === "/auth/logout")
  )
    return "standard";
}

function handoffCookie(headers: Headers) {
  const pairs = (headers.get("cookie")?.split(";") ?? [])
    .map((part) => part.trim())
    .filter((pair) => cookieName(pair) === handoffName);
  const [pair] = pairs;
  return pairs.length === 1 && pair?.startsWith(handoffName + "=") && !/[\s,]/u.test(pair)
    ? pair
    : undefined;
}

function copyHandoffCookie(source: Headers, dest: Headers) {
  for (const raw of source.getSetCookie())
    if (raw.startsWith(handoffName + "="))
      dest.append("set-cookie", scopedCookie(raw, studioGame.serviceBase + handoff));
}

function route(
  path: string,
  method: string,
  html: boolean,
  site: ProductionSite,
): Route | undefined {
  const read = method === "GET" || method === "HEAD";
  if (path === studioTasks)
    return site.motion && site.forward && method === "GET" ? { target: "site", path } : undefined;
  for (const app of [studioMotion, studioGame]) {
    const target = app.studio;
    const enabled = site[target];
    const prefix = target === MOTION_PRODUCT ? shell : "";
    if (within(path, app.shellAssetPrefix)) {
      const local = path.slice(app.shellAssetPrefix.length);
      if (!read) return;
      if (enabled && (HASHED_ASSET.test(local) || local.startsWith(appReleasePath(target))))
        return { target, path: prefix + local, asset: true };
      if (target === GAME_PRODUCT && site.forward) {
        const file = siteAsset(local);
        if (file) return { target: "site", path: file, asset: true };
      }
      if (
        enabled &&
        target === MOTION_PRODUCT &&
        !within(local, "/mcp-ui") &&
        local !== "/install.md" &&
        publicAsset(local, method)
      )
        return { target, path: studioMotion.serviceBase + local, asset: true };
      return;
    }
    if (within(path, app.serviceBase)) {
      const local = path.slice(app.serviceBase.length);
      if (target === GAME_PRODUCT && within(local, "/auth")) {
        if (!enabled && !site.forward) return;
        const auth = gameAuth(local, method);
        if (!auth || (auth !== "standard" && site.testTarget !== "sm")) return;
        return { target: "site", path: local, gameSession: auth === "upgrade" };
      }
      if (!enabled) return;
      if (local === registry || local === CAMPAIGNS_PATH || local === FEATURE_PROBE_PATH)
        return read ? { target, path: prefix + local } : undefined;
      if (local === OFREP_BULK_PATH || local === FEATURE_EVENTS_PATH)
        return method === (local === OFREP_BULK_PATH ? "POST" : "GET")
          ? { target, path: prefix + local }
          : undefined;
      if (!local || within(local, "/__od")) return;
      if (target === MOTION_PRODUCT) {
        if (local === "/session" || local === "/logout") return { target, path: shell + local };
        if (!/^\/(?:motion-api|auth|api|connect)(?:\/|$)/u.test(local)) return;
        return { target, path };
      }
      return { target, path: ogsdApi + local };
    }
    if (within(path, app.mountBase)) {
      const suffix = path.slice(app.mountBase.length);
      if (reservedMountPath(suffix)) return;
      const game = target === GAME_PRODUCT;
      const local = (game ? ogsdBase : motionMount.mountBase) + suffix;
      if (read && html && enabled) return { target, path: local };
      if (game && site.forward && read)
        return {
          target: "site",
          path: site.game ? local : editorId.test(suffix) ? suffix : "/game" + suffix,
        };
      return;
    }
  }
  const editor = path.slice(studioRoot.length);
  if (read && html && path.startsWith(studioRoot + "/") && editorId.test(editor) && site.game)
    return { target: "game", path: studioGame.mountBase + editor, alias: true };
  if (!site.forward) return;
  if (
    read &&
    html &&
    site.motion &&
    [
      studioDestinations.library,
      studioDestinations.threeD,
      studioDestinations.shorts,
      studioDestinations.marketing,
      studioDestinations.explainer,
    ].includes(path)
  )
    return { target: "site", path: editor };
  if (within(path, siteApi)) {
    if (site.testTarget === "sm" && site.game) {
      const cover = studioCoverPath(path, method);
      if (cover) return { target: "game", path: cover };
    }
    const local = path.slice(siteApi.length);
    if (
      (read && siteEndpoint(local)) ||
      (site.testTarget === "sm" && smSiteRequests.has(method + " " + local)) ||
      siteProducts.some((rule) => rule.test(method + " " + local))
    )
      return { target: "site", path: local };
    return;
  }
  if (!within(path, studioRoot) || within(path, studioApi)) return;
  const local = path.slice(studioRoot.length) || "/";
  if (
    !read ||
    !html ||
    /^\/(?:studio|studios|_api|api|auth|cloud-api|motion-api|connect|share|mcp|mcp-ui|oauth|\.well-known|assets|design-system|__od)(?:\/|$)/iu.test(
      local,
    )
  )
    return;
  return { target: "site", path: local };
}

function validSource(
  c: Context<{ Bindings: HttpBindings }>,
  studio: Studio,
  origin: URL,
  site: ProductionSite,
) {
  const request = c.env.incoming;
  const headers = request.headers;
  if (
    headers.host !== studio.host ||
    headers["x-forwarded-host"] !== origin.host ||
    headers["x-forwarded-proto"] !== "https" ||
    headers["x-original-uri"] !== request.url ||
    headers["x-forwarded-for"]?.toString().split(",").length !== studio.trusted.length ||
    headers.forwarded !== undefined ||
    [
      "host",
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-original-uri",
      "origin",
      "cookie",
      "sec-fetch-site",
      "cf-connecting-ip",
    ].some((key) => (request.headersDistinct[key]?.length ?? 0) > 1)
  )
    return;
  return productionIp(request, studio.trusted, site.test ? site.testTarget : undefined);
}

const attemptPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
function bindSilentAttempt(
  headers: Headers,
  auth: string,
  start: string | null,
  callback: URL | undefined,
  cookies: string,
) {
  const location = headers.get("location");
  if (!location) return;
  const dest = URL.parse(location, "https://local.invalid");
  if (!dest) return;
  const complete = auth + "/silent-complete";
  const state = (callback ?? dest).searchParams.get("state");
  let attempt = start;
  if (state && (callback || (start && dest.pathname !== complete))) {
    const name =
      "__Secure-od_resume_" + createHash("sha256").update(state).digest("hex").slice(0, 32);
    if (callback) {
      const matches = cookies
        .split(";")
        .map((pair) => pair.trim())
        .filter((pair) => pair.startsWith(name + "="));
      if (matches.length !== 1) return;
      attempt = matches[0]!.slice(name.length + 1);
    }
    if (!attempt || !attemptPattern.test(attempt)) return;
    headers.append(
      "set-cookie",
      name +
        "=" +
        (callback ? "" : attempt) +
        "; Path=" +
        auth +
        "/callback; Max-Age=" +
        (callback ? "0" : "600") +
        "; HttpOnly; Secure; SameSite=Lax",
    );
  }
  if (
    attempt &&
    attemptPattern.test(attempt) &&
    dest.pathname === complete &&
    location.startsWith(complete)
  ) {
    dest.searchParams.set("attempt", attempt);
    headers.set("location", complete + dest.search);
  }
}

function completion(location?: string) {
  return new Response(location ? null : "<!doctype html>", {
    status: location ? 302 : 200,
    headers: {
      ...(location && { location }),
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": framePolicy,
      "x-frame-options": "SAMEORIGIN",
      "referrer-policy": "no-referrer",
      "cache-control": "private, no-store",
    },
  });
}

function loginTarget(url: URL, base: string) {
  const values = url.searchParams.getAll("returnTo");
  const back = values[0];
  if (
    values.length === 1 &&
    back === studioGame.services.auth + "/silent-complete" &&
    url.searchParams.getAll("prompt").length === 1 &&
    url.searchParams.get("prompt") === "none" &&
    !url.searchParams.has("popup") &&
    !url.searchParams.has("switch")
  )
    return;
  if (
    values.length !== 1 ||
    !isInAppPath(back) ||
    !within(new URL(back, url).pathname, studioRoot) ||
    within(new URL(back, url).pathname, studioApi) ||
    /%(?:25|2e|2f|5c|00|0a|0d)/iu.test(back.split(/[?#]/u, 1)[0] ?? "")
  )
    url.searchParams.set("returnTo", base + "/");
}

async function originalSite(
  request: Request,
  send: NonNullable<GatewayOptions["fetch"]>,
  asset: boolean,
  services: Services,
) {
  const url = new URL(request.url);
  if (url.pathname === "/auth/login") loginTarget(url, studioGame.mountBase);
  for (const name of Array.from(request.headers.keys())) {
    if (name.startsWith("x-od-") || name.endsWith("-workspace-id") || name === "authorization")
      request.headers.delete(name);
  }
  const upstream = new URL(services.service);
  upstream.pathname = url.pathname;
  upstream.search = url.search;
  try {
    const response = await proxy(upstream, {
      raw: request,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
      redirect: "manual",
      customFetch: (req) => send(req),
    });
    const original = new Headers(response.headers);
    response.headers.delete("set-cookie");
    if (asset && !assetResponse(url.pathname, response)) {
      await response.body?.cancel();
      return failure(response.status === 502 ? 502 : 404);
    }
    if (asset) {
      response.headers.set("x-content-type-options", "nosniff");
      if (url.pathname.endsWith(".svg"))
        response.headers.set("content-security-policy", "sandbox; default-src 'none'");
    }
    if (url.pathname === gameComplete && response.status === 200) {
      const denied = original.get("x-frame-options")?.toUpperCase() === "DENY";
      response.headers.set("x-frame-options", denied ? "DENY" : "SAMEORIGIN");
      response.headers.append(
        "content-security-policy",
        denied ? "frame-ancestors 'none'" : framePolicy,
      );
    }
    if (original.has("set-cookie")) response.headers.set("cache-control", "private, no-store");
    if (gameAuth(url.pathname, request.method))
      copyLaneCookies(
        original,
        response.headers,
        studioRoot,
        url.pathname === "/auth/logout",
        false,
      );
    if (within(url.pathname, handoff)) copyHandoffCookie(original, response.headers);
    return response;
  } catch {
    return failure(502);
  }
}

function publicPolicy(headers: Headers, origin: URL, internal: Set<string>) {
  for (const name of ["content-security-policy", "content-security-policy-report-only"]) {
    const policy = headers.get(name);
    if (!policy) continue;
    const rewritten = policy.replace(/[^\s;,]+/gu, (token) =>
      internal.has(token) ? origin.origin : token,
    );
    if (rewritten !== policy) headers.set(name, rewritten);
  }
}

function rewriteInternal(headers: Headers, motion: boolean, url: URL) {
  if (within(url.pathname, "/auth"))
    url.pathname = (motion ? studioMotion : studioGame).serviceBase + url.pathname;
  else if (!motion && siteEndpoint(url.pathname)) url.pathname = siteApi + url.pathname;
  const fragment = !url.hash && url.href.endsWith("#") ? "#" : "";
  headers.set(
    "location",
    studioHref(url.pathname + url.search + url.hash, motion ? MOTION_PRODUCT : GAME_PRODUCT) +
      fragment,
  );
}

export function studioHandler(
  options: GatewayOptions,
  site: ProductionSite,
  studio: Studio,
  create: (options: GatewayOptions, game: boolean) => Gateway,
) {
  const services = site.test ? testServices(site.testTarget) : productionServices;
  const origin = new URL(studio.publicOrigin);
  const internal = new Set([
    origin.origin,
    "https://" + studio.host,
    services.motion,
    services.service,
    ...(site.test ? [testServices(site.testTarget).origin] : []),
  ]);
  const policyOrigins = site.test ? new Set([...internal, studioOrigin]) : internal;
  const { client, scoped } = clientScope(
    { ...options, studioOrigin: studio.publicOrigin, responseHeaderHosts: new Set([origin.host]) },
    origin,
  );
  const redirect = studioRedirects(site, origin, internal);
  const send = scoped.fetch!;
  scoped.fetch = async (request, stream) => {
    const url = new URL(request.url);
    const isMotion = url.origin === services.motion;
    const callback = studio.redirects.get(isMotion ? "motion" : "game");
    request.headers.delete("x-od-oidc-callback");
    if (callback && within(url.pathname, "/auth"))
      request.headers.set("x-od-oidc-callback", callback);
    const response = await send(request, stream);
    if (!redirect(response, request.method, url.pathname, isMotion)) {
      await response.body?.cancel();
      return failure(502);
    }
    return response;
  };
  const motion = site.motion && create(scoped, false);
  const game = site.game && create(scoped, true);
  return async (c: Context<{ Bindings: HttpBindings }>) => {
    const ip = validSource(c, studio, origin, site);
    if (!ip) return failure(403);
    if (options.isDraining?.()) return failure(503);
    const raw = c.env.incoming.url ?? "";
    const html = acceptsHtml(c.req.header("accept"));
    const checked = checkedRoute(
      raw,
      [studioRoot, studioAssets],
      (path) => route(path, c.req.method, html, site)?.target ?? "missing",
    );
    if (checked === "too-long") return failure(414);
    const path = raw.split("?", 1)[0] ?? "";
    if (checked === "invalid")
      return failure(site.testTarget === "sm" && path.startsWith(studioCoverBase) ? 404 : 400);
    if (path === studioTasks && raw !== path) return failure(404);
    if (path !== new URL(c.req.url).pathname) return failure(400);
    const selected = route(path, c.req.method, html, site);
    if (!selected || checked !== selected.target) return failure(404);
    const { target, asset } = selected;
    if (forbiddenHeaders.some((name) => c.req.raw.headers.has(name))) return failure(400);
    const callback = studio.redirects.get(target === MOTION_PRODUCT ? target : "game");
    const auth = target === MOTION_PRODUCT ? studioMotion.services.auth : studioGame.services.auth;
    const callbackPath = within(path, auth + "/callback");
    if (
      callbackPath &&
      studio.publicOrigin + path !== (callback ?? studio.publicOrigin + auth + "/callback")
    )
      return failure(404);
    const cross = c.req.header("origin");
    const source = c.req.header("sec-fetch-site");
    if (
      path === auth + "/silent-complete" &&
      c.req.method === "GET" &&
      cross === undefined &&
      c.req.header("sec-fetch-mode") === "navigate" &&
      c.req.header("sec-fetch-dest") === "document"
    ) {
      const home = target === MOTION_PRODUCT ? studioMotion.home : studioGame.home;
      const params = new URL(raw, origin).searchParams;
      const values = params.getAll("od_sso");
      const result =
        params.has("error") || params.getAll("attempt").length > 1
          ? "retry"
          : !values.length
            ? "complete"
            : values.length === 1 &&
                /^(?:miss|login_required|interaction_required|consent_required|account_selection_required)$/u.test(
                  values[0]!,
                )
              ? "miss"
              : "retry";
      const attempt = params.get("attempt");
      return completion(
        home +
          "?od_studio_resume=silent&result=" +
          result +
          (attempt && attemptPattern.test(attempt) ? "&attempt=" + attempt : "") +
          "#",
      );
    }
    // Chromium retains the IdP's fetch site through the callback. End the frame without forwarding credentials.
    if (
      path === auth + "/silent-complete" &&
      c.req.method === "GET" &&
      cross === undefined &&
      (source === "same-site" || source === "cross-site") &&
      c.req.header("sec-fetch-mode") === "navigate" &&
      c.req.header("sec-fetch-dest") === "iframe"
    )
      return completion();
    const write = !["GET", "HEAD"].includes(c.req.method);
    if (
      ((write || cross !== undefined) && cross !== studio.publicOrigin) ||
      ((write || within(path, studioApi)) &&
        source &&
        source !== "same-origin" &&
        !(
          c.req.method === "GET" &&
          (callbackPath || path === auth + "/login" || path === handoffComplete)
        ))
    )
      return failure(403);
    if (target === "site" && !studio.gameAmrSync) {
      if (selected.path === gameSync)
        return completion(studioGame.serviceBase + gameComplete + "?result=skipped");
      if (selected.path === gameComplete) return completion();
    }
    const url = new URL(raw, origin);
    if (selected.alias) {
      return new Response(null, {
        status: 307,
        headers: {
          Location: selected.path + url.search,
          "Cache-Control": "private, no-store",
          Vary: "Accept",
        },
      });
    }
    const attempt =
      path === auth + "/login" &&
      url.searchParams.get("prompt") === "none" &&
      url.searchParams.get("returnTo") === auth + "/silent-complete" &&
      c.req.header("sec-fetch-dest") === "document"
        ? url.searchParams.get("attempt")
        : null;
    if (path === auth + "/login") url.searchParams.delete("attempt");
    url.pathname = selected.path;
    if (callbackPath) url.pathname = url.pathname.replace(/\/callback\/[^/]+$/u, "/callback");
    const request = new Request(url, c.req.raw);
    request.headers.set("host", origin.host);
    request.headers.delete("x-original-uri");
    request.headers.delete("x-od-public-origin");
    request.headers.delete("x-od-oidc-callback");
    if (asset) {
      request.headers.delete("cookie");
      request.headers.delete("authorization");
    }
    if (path === studioTasks)
      return client.run(ip, () => studioTaskList(request, services, scoped.fetch!));
    const jar = laneCookies(request.headers, target === MOTION_PRODUCT);
    if (!jar) return failure(400);
    const state =
      target === "site" && within(selected.path, handoff) && handoffCookie(request.headers);
    const forwarded = [jar.all, state].filter(Boolean).join("; ");
    if (forwarded) request.headers.set("cookie", forwarded);
    else request.headers.delete("cookie");
    return client.run(ip, async () => {
      if (selected.gameSession) {
        const denied = await requireGameSession(scoped.fetch!, request, services.service, jar);
        if (denied) return denied;
      }
      const handler = target === MOTION_PRODUCT ? motion : game;
      const response =
        target === "site"
          ? await originalSite(request, scoped.fetch!, !!asset, services)
          : handler
            ? await handler.fetch(request, c.env)
            : failure(503);
      if (!asset || !response.ok || response.headers.has("set-cookie"))
        response.headers.set("cache-control", "private, no-store");
      if (asset) response.headers.delete("set-cookie");
      if (within(path, studioGame.mountBase)) response.headers.append("vary", "Accept");
      if (within(path, studioApi)) response.headers.set("referrer-policy", "no-referrer");
      publicPolicy(response.headers, origin, policyOrigins);
      const isMotion = target === MOTION_PRODUCT;
      const destination = redirect(response, c.req.method, selected.path, isMotion);
      if (!destination) {
        await response.body?.cancel();
        return failure(502);
      }
      if (destination instanceof URL) rewriteInternal(response.headers, isMotion, destination);
      if ((attempt || callbackPath) && response.status === 302)
        bindSilentAttempt(
          response.headers,
          auth,
          attempt,
          callbackPath ? url : undefined,
          c.req.header("cookie") ?? "",
        );
      return response;
    });
  };
}
