import mount from "../../../registry/game-mount.json" with { type: "json" };
import { isInAppPath, productBasePath } from "@opendesignai/contracts";
import { GAME_AUTH_PREFIX, GAME_PRODUCT, gamePageTarget } from "../../../registry/game-routing.ts";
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
  /^GET \/(?:games|agent-runtimes|settings\/agents|super-agent\/chats)$/u,
  /^GET \/games\/[\w~-]+(?:\/(?:card|preview-url|tuning|remix-state|files|handoff|trailer|load-status|mechanic))?$/u,
  /^POST \/games(?:\/[\w~-]+\/(?:update-meta|remix|remix-state|tuning\/(?:draft|commit|presets|reset)|load-reset|play|reaction|favorite))?$/u,
  /^PUT \/games\/[\w~-]+\/tuning\/draft$/u,
  /^DELETE \/games\/[\w~-]+$/u,
  /^GET \/super-agent\/chats\/[\w~-]+(?:\/events)?$/u,
  /^POST \/super-agent\/chats(?:\/[\w~-]+\/(?:turn|stop))?$/u,
];

export function gameTarget(url: URL, method: string) {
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
  if (apiRoutes.some((pattern) => pattern.test(method + " " + relative)))
    return "/cloud-api" + relative;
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

export async function gameResponse(response: Response, target: string) {
  const headers = new Headers(response.headers);
  const auth = target.startsWith("/auth/");
  const cors = [...headers.keys()].filter((key) => key.startsWith("access-control-"));
  for (const key of cors) headers.delete(key);
  if (auth) scopeGameCookies(headers);
  else headers.delete("set-cookie");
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
    const prefix = target.slice(0, -"/preview-url".length) + "/play/";
    url.pathname = url.pathname.replace(/^\/motion-api\//u, "/cloud-api/");
    if (
      url.origin !== mount.fixedPreviewOrigin ||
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
