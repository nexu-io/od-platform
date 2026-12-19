import mount from "../../../registry/game-mount.json" with { type: "json" };
import { isInAppPath, productBasePath } from "@opendesignai/contracts";
import { GAME_AUTH_PREFIX, GAME_PRODUCT, gamePageTarget } from "../../../registry/game-routing.ts";
import { gameFile } from "./game-files.ts";
import { gameOrigin } from "./game-session-request.ts";
import { scopeGameCookies } from "./game-oidc-cookies.ts";
import { isRecord } from "../../../registry/motion-delivery.ts";
import { boundedJson, failure, jsonMedia } from "./game-session-response.ts";

const base = productBasePath(GAME_PRODUCT);
const silent = GAME_AUTH_PREFIX + "/silent-complete";

function safeReturn(value: string) {
  if (!isInAppPath(value)) return false;
  const path = value.split(/[?#]/u, 1)[0] ?? "";
  return path === "/" || path === silent || Boolean(gamePageTarget(path, base));
}

function validLogin(params: URLSearchParams) {
  const returns = params.getAll("returnTo");
  return returns.length <= 1 && safeReturn(returns[0] ?? base) && !params.has("popup");
}

const apiRoutes = [
  /^POST \/super-agent\/uploads\/tickets$/u,
  /^POST \/super-agent\/uploads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/confirm$/u,
  /^GET \/(?:games|agent-runtimes|settings\/agents|super-agent\/chats)$/u,
  /^GET \/games\/[\w~-]+(?:\/(?:card|preview-url|tuning|remix-state|files|handoff|trailer|load-status|mechanic))?$/u,
  /^POST \/games(?:\/[\w~-]+\/(?:remix|remix-state|tuning\/(?:commit|reset)|load-reset|play|reaction|favorite))?$/u,
  /^PUT \/games\/[\w~-]+\/tuning\/draft$/u,
  /^DELETE \/games\/[\w~-]+$/u,
  /^GET \/super-agent\/chats\/[\w~-]+(?:\/events)?$/u,
  /^POST \/super-agent\/chats(?:\/[\w~-]+\/(?:turn|stop))?$/u,
  /^(?:PATCH|DELETE) \/super-agent\/chats\/[\w~-]+$/u,
  /^GET \/super-agent\/(?:resources|preferences|files)$/u,
  /^PATCH \/super-agent\/preferences$/u,
  /^POST \/super-agent\/chats\/[\w~-]+\/(?:approve|compact|model|queue|annotations|preview-snapshot)$/u,
  /^(?:PATCH|DELETE) \/super-agent\/chats\/[\w~-]+\/queue\/[\w~-]+$/u,
  /^POST \/super-agent\/chats\/[\w~-]+\/queue\/[\w~-]+\/send$/u,
  /^POST \/super-agent\/(?:feedback|preview-annotations\/[\w~-]+|external-tasks\/game\/[\w~-]+\/dismiss)$/u,
  /^POST \/agent-runtimes\/bridge\/[\w~-]+\/inspect\/[\w~-]+$/u,
  /^PUT \/games\/community-feed\/[\w~-]+\/(?:like|reactions)$/u,
  /^PUT \/games\/community-follows$/u,
  /^POST \/games\/(?:random-trial|model-preview-ticket)$/u,
  /^POST \/games\/[\w~-]+\/(?:mechanic-verify|trailer)$/u,
  /^GET \/games\/[\w~-]+\/compliance-audit$/u,
  /^(?:GET|POST|DELETE) \/web-publish\/(?:motion|design)\/[\w~-]+$/u,
  /^GET \/publish\/wechat\/state\/[\w~-]+$/u,
  /^POST \/publish\/wechat\/state\/[\w~-]+\/(?:appid|confirm|confirm-upload|ip-check|preview|upload)$/u,
  /^(?:GET|PUT) \/publish\/wechat\/credentials$/u,
  /^GET \/model-catalog\/search$/u,
  /^POST \/model-catalog\/(?:open|acquire|import)$/u,
];

const gameMediaRoutes = [
  /^(?:GET|POST|DELETE) \/web-publish\/game\/[\w~-]+$/u,
  /^GET \/models(?:\/(?:status|catalog))?$/u,
  /^GET \/(?:template-catalog|brand-kits\/[\w~-]+)$/u,
  /^POST \/phase1\/call$/u,
];

function jsonRead(relative: string, query: URLSearchParams) {
  if (relative === "/super-agent/file-content") return !query.has("raw");
  if (/^\/super-agent\/uploads\/[\w~-]+$/u.test(relative))
    return query.get("format") === "json" && query.size === 1;
  return (
    /^\/games\/[\w~-]+\/export$/u.test(relative) &&
    query.get("report") === "1" &&
    query.getAll("report").length === 1
  );
}

export function isGameLocale(url: URL, method: string) {
  return (
    (method === "GET" || method === "HEAD") &&
    !url.search &&
    /^\/api\/game\/games\/locales\/[a-f0-9]{64}\.json$/u.test(url.pathname)
  );
}

export function gameTarget(url: URL, method: string, dest: string | null) {
  const path = url.pathname;
  if (path.startsWith(GAME_AUTH_PREFIX + "/")) {
    const name = path.slice(GAME_AUTH_PREFIX.length + 1);
    if (name === "login" && !validLogin(url.searchParams)) return;
    if (method === "GET" && /^(?:login|callback|silent-complete|me|session)$/u.test(name))
      return "/auth/" + name;
    if (method === "POST" && name === "logout") return "/auth/logout";
    return;
  }
  if (path === "/api/game/healthz" && method === "GET") return "/api/health/ready";
  if (!path.startsWith("/api/game/")) return;
  const relative = path.slice("/api/game".length);
  if (relative === "/games/locales" || relative.startsWith("/games/locales/")) {
    if (isGameLocale(url, method)) return "/cloud-api" + relative;
    return;
  }
  const key = method + " " + relative;
  if (gameMediaRoutes.some((pattern) => pattern.test(key))) return "/motion-api" + relative;
  if (
    (method === "GET" && jsonRead(relative, url.searchParams)) ||
    apiRoutes.some((pattern) => pattern.test(key))
  )
    return "/cloud-api" + relative;
  return gameFile(relative, method, url.searchParams, dest);
}

function redirect(raw: string, login: boolean) {
  if (!URL.canParse(raw, gameOrigin)) return;
  const url = new URL(raw, gameOrigin);
  if (url.username || url.password) return;
  if (url.origin !== gameOrigin)
    return login && url.origin === "https://vela-api.powerformer.net" ? url.href : undefined;
  const path = url.pathname.replace(/^\/auth\/(login|silent-complete)$/u, GAME_AUTH_PREFIX + "/$1");
  const destination = path + url.search + url.hash;
  if (path === GAME_AUTH_PREFIX + "/login" && validLogin(url.searchParams)) return destination;
  if (safeReturn(destination)) return destination;
}

export async function gameResponse(
  response: Response,
  target: string,
  guest?: URLSearchParams,
  previewOrigin = mount.fixedPreviewOrigin,
) {
  const headers = new Headers(response.headers);
  const auth = target.startsWith("/auth/");
  const cors = [...headers.keys()].filter((key) => key.startsWith("access-control-"));
  for (const key of cors) headers.delete(key);
  if (auth) scopeGameCookies(headers);
  else headers.delete("set-cookie");
  if (
    response.status !== 200 ||
    !target.startsWith("/cloud-api/games/locales/") ||
    !headers.has("cache-control")
  )
    headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  for (const name of ["connection", "transfer-encoding", "keep-alive", "refresh"])
    headers.delete(name);
  const location = headers.get("location");
  if (location !== null) {
    const rewritten = auth && redirect(location, target === "/auth/login");
    if (!rewritten) {
      await response.body?.cancel();
      return failure(502);
    }
    headers.set("location", rewritten);
  }
  const { status } = response;
  if (response.ok && target.endsWith("/preview-url")) {
    const value = await boundedJson(response, 65536);
    if (!isRecord(value) || typeof value.url !== "string" || !URL.canParse(value.url))
      return failure(502);
    const rawPath = value.url.split(/[?#]/u, 1)[0] ?? "";
    if (/%(?:2e|2f|5c)/iu.test(rawPath)) return failure(502);
    const url = new URL(value.url);
    if (guest) {
      const pin = guest.get("templatePublicationId");
      if (
        value.kind !== "template" ||
        value.isolated !== true ||
        (pin !== null &&
          (value.revision !== pin || url.searchParams.get("templatePublicationId") !== pin))
      )
        return failure(502);
    }
    const prefix = target.slice(0, -"/preview-url".length) + "/play/";
    url.pathname = url.pathname.replace(/^\/motion-api\//u, "/cloud-api/");
    if (
      url.origin !== previewOrigin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(prefix)
    )
      return failure(502);
    return Response.json(
      { ...value, url: url.href },
      { headers: { "cache-control": "private, no-store" } },
    );
  }
  const media = headers.get("content-type") ?? "";
  if (!auth && status >= 400 && status < 500) {
    if (/^text\/plain(?:\s*;|$)/iu.test(media)) {
      await response.body?.cancel();
      return failure(status);
    }
    if (!media) {
      if (response.body) {
        for await (const chunk of response.body) {
          if (chunk.byteLength) return failure(502);
        }
      }
      return failure(status);
    }
  }
  const stream =
    /^\/cloud-api\/super-agent\/chats\/[\w~-]+\/events$/u.test(target) &&
    /^text\/event-stream(?:\s*;|$)/iu.test(media);
  if (!auth && response.body && !jsonMedia.test(media) && !stream) {
    await response.body.cancel();
    return failure(502);
  }
  if (auth && /^text\/html\b/iu.test(media)) {
    const html = await response.text();
    for (const name of ["content-length", "content-encoding", "etag"]) headers.delete(name);
    return new Response(html.replaceAll('href="/auth/login?', 'href="/auth/game/login?'), {
      status,
      headers,
    });
  }
  return new Response(response.body, { status, headers });
}
