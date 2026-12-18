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
  studioOrigin,
  studioRoot,
  studioHref,
  within,
} from "../../../registry/studio.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import type { GatewayOptions, createGateway } from "./app.ts";
import { clientScope } from "./client-scope.ts";
import { productionIp } from "./game-full-site.ts";
import { checkedRoute } from "./game-full-site-route.ts";
import { failure } from "./game-session-response.ts";
import { laneCookies, copyLaneCookies } from "./lane-cookies.ts";
import { publicAsset } from "./lane-session.ts";
import type { ProductionSite } from "./production-route.ts";
import { acceptsHtml } from "./shell.ts";

type Studio = NonNullable<ProductionSite["studio"]>;
type Gateway = ReturnType<typeof createGateway> | false | undefined;
type Route = { target: "motion" | "game" | "site"; path: string; asset?: boolean; alias?: boolean };
const origin = new URL(studioOrigin);
const registry = "/__od/registry";
const shell = motionMount.shellAssetPrefix;
const siteApi = studioApi + "/site";
const siteEndpoint = /^\/(?:motion-api|cloud-api|api|connect|share|mcp|oauth)(?:\/|$)/u;
const editorId = /^\/editor\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\/?$/iu;

function siteAsset(path: string) {
  const [, build, file] = /^\/([\w-][\w.-]{0,127})(\/.+)$/u.exec(path) ?? [];
  if (
    !build ||
    !file ||
    ["assets", "__od"].includes(build.toLowerCase()) ||
    siteEndpoint.test(file.toLowerCase()) ||
    /^\/(?:auth|__od|healthz|readyz)(?:\/|$)/iu.test(file)
  )
    return;
  return file;
}

function route(
  path: string,
  method: string,
  html: boolean,
  site: ProductionSite,
): Route | undefined {
  const read = method === "GET" || method === "HEAD";
  for (const app of [studioMotion, studioGame]) {
    const target = app.studio;
    const prefix = target === MOTION_PRODUCT ? shell : "";
    if (within(path, app.shellAssetPrefix)) {
      const local = path.slice(app.shellAssetPrefix.length);
      if (!read) return;
      if (HASHED_ASSET.test(local) || local.startsWith(appReleasePath(target)))
        return { target, path: prefix + local, asset: true };
      if (target === GAME_PRODUCT && site.forward) {
        const file = siteAsset(local);
        if (file) return { target: "site", path: file, asset: true };
      }
      if (target === MOTION_PRODUCT && publicAsset(local, method))
        return { target, path: studioMotion.serviceBase + local, asset: true };
      return;
    }
    if (within(path, app.serviceBase)) {
      const local = path.slice(app.serviceBase.length);
      if (local === registry || local === CAMPAIGNS_PATH || local === FEATURE_PROBE_PATH)
        return read ? { target, path: prefix + local } : undefined;
      if (local === OFREP_BULK_PATH || local === FEATURE_EVENTS_PATH)
        return method === (local === OFREP_BULK_PATH ? "POST" : "GET")
          ? { target, path: prefix + local }
          : undefined;
      if (!local || within(local, "/__od")) return;
      if (target === MOTION_PRODUCT) {
        if (local === "/session" || local === "/logout") return { target, path: shell + local };
        if (!/^\/(?:motion-api|auth|api|mcp|oauth|connect)(?:\/|$)/u.test(local)) return;
        return { target, path };
      }
      if (within(local, "/auth"))
        return site.game || site.forward ? { target: "site", path: local } : undefined;
      return { target, path: ogsdApi + local };
    }
    if (within(path, app.mountBase)) {
      const suffix = path.slice(app.mountBase.length);
      if (/^\/_(?:svc|shell|api)(?:\/|$)/iu.test(suffix)) return;
      const game = target === GAME_PRODUCT;
      const local = (game ? ogsdBase : motionMount.mountBase) + suffix;
      if (read && html && (!game || site.game)) return { target, path: local };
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
  if (within(path, siteApi)) {
    const local = path.slice(siteApi.length);
    if (siteEndpoint.test(local)) return { target: "site", path: local };
    return;
  }
  if (!within(path, studioRoot) || within(path, studioApi)) return;
  const local = path.slice(studioRoot.length) || "/";
  if (
    !read ||
    !html ||
    siteEndpoint.test(local) ||
    /^\/(?:studio|studios|_api|api|auth|cloud-api|motion-api|assets|design-system|__od)(?:\/|$)/iu.test(
      local,
    )
  )
    return;
  return { target: "site", path: local };
}

function validSource(c: Context<{ Bindings: HttpBindings }>, studio: Studio) {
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
  return productionIp(request, studio.trusted);
}

function loginTarget(url: URL, base: string) {
  const values = url.searchParams.getAll("returnTo");
  const back = values[0];
  if (
    values.length !== 1 ||
    !isInAppPath(back) ||
    !within(new URL(back, origin).pathname, studioRoot) ||
    within(new URL(back, origin).pathname, studioApi) ||
    /%(?:25|2e|2f|5c|00|0a|0d)/iu.test(back.split(/[?#]/u, 1)[0] ?? "")
  )
    url.searchParams.set("returnTo", base + "/");
}

async function originalSite(
  request: Request,
  send: NonNullable<GatewayOptions["fetch"]>,
  asset: boolean,
) {
  const url = new URL(request.url);
  if (url.pathname === "/auth/login") loginTarget(url, studioGame.mountBase);
  request.headers.delete("authorization");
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
    if (
      asset &&
      /^(?:text\/html|application\/(?:json|xhtml\+xml))\b/iu.test(
        response.headers.get("content-type") ?? "",
      )
    ) {
      await response.body?.cancel();
      return failure(404);
    }
    if (!asset) copyLaneCookies(original, response.headers, studioRoot, false, false);
    return response;
  } catch {
    return failure(502);
  }
}

function redirect(headers: Headers, motion: boolean, path: string) {
  const location = headers.get("location");
  if (!location) return;
  const url = URL.parse(location, new URL(path, origin));
  if (!url || ![studioOrigin, services.motion, services.service].includes(url.origin)) return;
  if (within(url.pathname, "/auth"))
    url.pathname = (motion ? studioMotion : studioGame).serviceBase + url.pathname;
  else if (!motion && siteEndpoint.test(url.pathname)) url.pathname = siteApi + url.pathname;
  else if (!motion && editorId.test(url.pathname)) url.pathname = studioRoot + url.pathname;
  headers.set("location", studioHref(url.pathname + url.search + url.hash));
}

export function studioHandler(
  options: GatewayOptions,
  site: ProductionSite,
  studio: Studio,
  create: (options: GatewayOptions, game: boolean) => Gateway,
) {
  const { client, scoped } = clientScope(
    { ...options, studio: true, responseHeaderHosts: new Set([origin.host]) },
    origin,
  );
  const send = scoped.fetch!;
  scoped.fetch = (request, stream) => {
    const url = new URL(request.url);
    const callback = studio.redirects.get(url.origin === services.motion ? "motion" : "game");
    request.headers.delete("x-od-oidc-callback");
    if (callback && within(url.pathname, "/auth"))
      request.headers.set("x-od-oidc-callback", callback);
    return send(request, stream);
  };
  const motion = site.motion && create(scoped, false);
  const game = site.game && create(scoped, true);
  return async (c: Context<{ Bindings: HttpBindings }>) => {
    const ip = validSource(c, studio);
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
    if (checked === "invalid") return failure(400);
    const path = raw.split("?", 1)[0] ?? "";
    if (path !== new URL(c.req.url).pathname) return failure(400);
    const selected = route(path, c.req.method, html, site);
    if (!selected || checked !== selected.target) return failure(404);
    const { target, asset } = selected;
    const cross = c.req.header("origin");
    const source = c.req.header("sec-fetch-site");
    const write = !["GET", "HEAD"].includes(c.req.method);
    if (
      ((write || cross !== undefined) && cross !== studioOrigin) ||
      ((write || within(path, studioApi)) &&
        source &&
        source !== "same-origin" &&
        !(!write && /\/auth\/(?:login|callback|silent-complete)(?:\/[\w-]+)?$/u.test(path)))
    )
      return failure(403);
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
    url.pathname = selected.path;
    const callback = studio.redirects.get(target === MOTION_PRODUCT ? target : "game");
    const auth = target === MOTION_PRODUCT ? studioMotion.services.auth : studioGame.services.auth;
    if (within(path, auth + "/callback")) {
      if (studioOrigin + path !== (callback ?? studioOrigin + auth + "/callback"))
        return failure(404);
      url.pathname = url.pathname.replace(/\/callback\/[^/]+$/u, "/callback");
    }
    const request = new Request(url, c.req.raw);
    request.headers.set("host", origin.host);
    request.headers.delete("x-original-uri");
    request.headers.delete("x-od-public-origin");
    request.headers.delete("x-od-oidc-callback");
    if (asset) {
      request.headers.delete("cookie");
      request.headers.delete("authorization");
    }
    const jar = laneCookies(request.headers, target === MOTION_PRODUCT);
    if (!jar) return failure(400);
    if (jar.all) request.headers.set("cookie", jar.all);
    else request.headers.delete("cookie");
    return client.run(ip, async () => {
      const handler = target === MOTION_PRODUCT ? motion : game;
      const response =
        target === "site"
          ? await originalSite(request, scoped.fetch!, !!asset)
          : handler
            ? await handler.fetch(request, c.env)
            : failure(503);
      if (!asset || !response.ok || response.headers.has("set-cookie"))
        response.headers.set("cache-control", "private, no-store");
      if (asset) response.headers.delete("set-cookie");
      if (within(path, studioGame.mountBase)) response.headers.append("vary", "Accept");
      if (within(path, studioApi)) response.headers.set("referrer-policy", "no-referrer");
      redirect(response.headers, target === MOTION_PRODUCT, selected.path);
      return response;
    });
  };
}
