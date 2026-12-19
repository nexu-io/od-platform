import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { isRecord } from "../../../registry/motion-delivery.ts";
import { lookupIdentity, oidcIdentity, upstreamHeaders } from "./game-oidc.ts";
import { boundedJson, failure } from "./game-session-response.ts";
import { clearsMotionSession, copyLaneCookies, laneCookies, scopedCookie } from "./lane-cookies.ts";
import type { MotionMount } from "./motion-mount.ts";

const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie" };
export const templateMedia =
  /^\/api\/templates\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/(?:poster|preview)$/u;
const switchPath = "/motion-api/account/workspaces/switch";
type Send = (request: Request) => Promise<Response>;
type Jar = NonNullable<ReturnType<typeof laneCookies>>;

const discovery = new Set([
  "/.well-known/oauth-authorization-server/motion/_svc",
  "/.well-known/oauth-protected-resource/motion/_svc/mcp",
]);
const oauth = new Set(["/oauth/register", "/oauth/token", "/oauth/revoke"]);
const controlled = new Set([
  switchPath,
  "/auth/logout",
  "/auth/login",
  "/auth/callback",
  "/auth/silent-complete",
  "/oauth/authorize",
  "/mcp",
  ...oauth,
  ...discovery,
]);

export function invalidServicePath(path: string) {
  if (/\\|\/\/|%(?:2f|5c|2e)/iu.test(path)) return failure(400);
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return failure(400);
  }
  if (/\p{Cc}|%[a-f0-9]{2}/iu.test(decoded)) return failure(400);
  const normalized = decoded.replace(/\/$/u, "").toLowerCase();
  if (controlled.has(normalized) && path !== normalized) return failure(400);
}

function externalProtocol(path: string, method: string) {
  return (
    (path === "/mcp" && ["GET", "POST", "DELETE"].includes(method)) ||
    (method === "POST" && oauth.has(path))
  );
}

const runtimeConfig = "/api/motion/runtime-config";

export function publicService(path: string, method: string) {
  if (externalProtocol(path, method)) return true;
  if (method === "OPTIONS") return path === "/mcp" || oauth.has(path) || discovery.has(path);
  return (
    publicAsset(path, method) ||
    ((method === "GET" || method === "HEAD") &&
      (discovery.has(path) ||
        [
          "/api/health",
          "/motion-api/health",
          runtimeConfig,
          "/api/template-catalog",
          "/motion-api/template-catalog",
          "/connect/integration",
          "/connect/config",
          "/connect/guide",
          "/__hyperframes_config",
        ].includes(path)))
  );
}

export function publicAsset(path: string, method: string) {
  return (
    (method === "GET" || method === "HEAD") &&
    (["/install.md", "/preview-browser-export.js", "/favicon.svg", "/favicon.ico"].includes(path) ||
      /^\/(?:mcp-ui|design-system|web|editor-assets|guide-assets|icons\/timeline)(?:\/|$)/u.test(
        path,
      ))
  );
}

async function readSession(send: Send, request: Request) {
  const result = await lookupIdentity(send, request);
  if (result.status !== 200) {
    await result.body?.cancel();
    if (result.status === 401) return null;
    throw new Error("Session lookup unavailable");
  }
  const identity = oidcIdentity(await boundedJson(result, 65_536));
  if (identity instanceof Response && identity.status === 401) return null;
  if (!identity || identity instanceof Response) throw new Error("Invalid session identity");
  return identity;
}

async function compare(send: Send, game: Request | undefined, motion: Request | undefined) {
  if (!game) return { state: "game_signed_out" };
  try {
    const owner = await readSession(send, game);
    if (!owner) return { state: "game_signed_out" };
    const current = motion && (await readSession(send, motion));
    if (!current) return { state: "motion_signed_out" };
    if (owner.account !== current.account) return { state: "account_mismatch" };
    if (owner.workspace === current.workspace) return { state: "matched" };
    const list = current.value.workspaces;
    const matches: unknown[] = Array.isArray(list)
      ? list.filter(
          (item: unknown) => isRecord(item) && item.externalWorkspaceId === owner.workspace,
        )
      : [];
    const id = matches.length === 1 && isRecord(matches[0]) ? matches[0].id : undefined;
    return {
      state: "workspace_mismatch",
      target: typeof id === "string" && id.trim() ? id : undefined,
    };
  } catch {
    return { state: "unavailable" };
  }
}

async function confirmed(response: Response) {
  const data = await boundedJson(response, 4096);
  return response.status === 200 && isRecord(data) && data.ok === true;
}

async function signOut(send: Send, request: Request, headers: Headers, base: string) {
  try {
    const response = await send(request);
    if (!(await confirmed(response))) return false;
    copyLaneCookies(response.headers, headers, base, true);
    return true;
  } catch {
    console.warn("od-platform gateway: lane logout unavailable");
    return false;
  }
}

async function logout(
  send: Send,
  game: Request | undefined,
  motion: () => Request,
  jar: Jar,
  base: string,
  retry: boolean,
) {
  const headers = new Headers(privateHeaders);
  const result = (ok: boolean) => {
    const resume = ok && !game && clearsMotionSession(headers, jar.names);
    return Response.json(resume ? { ok, state: "motion_signed_out" } : { ok }, {
      headers,
      status: ok ? 200 : 503,
    });
  };
  if (game && !(await signOut(send, game, headers, "/"))) return result(false);
  if (await signOut(send, motion(), headers, base)) return result(true);
  if (retry) {
    console.warn("od-platform gateway: retrying Motion logout");
    if (await signOut(send, motion(), headers, base)) return result(true);
  }
  if (game)
    for (const name of jar.names)
      headers.append("Set-Cookie", scopedCookie(name + "=; Max-Age=0", base));
  return result(false);
}

function rejected(state: string, probe = false) {
  const status =
    state === "unavailable" ? 503 : probe ? 200 : state.endsWith("_signed_out") ? 401 : 403;
  return Response.json({ state }, { status, headers: privateHeaders });
}

export async function requireGameSession(send: Send, request: Request, service: string, jar: Jar) {
  if (!jar.present) return rejected("game_signed_out");
  try {
    const me = new Request(service + "/auth/me", {
      headers: upstreamHeaders(jar.session, undefined, new URL(request.url).host),
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
    });
    if (!(await readSession(send, me))) return rejected("game_signed_out");
  } catch {
    return rejected("unavailable");
  }
}

async function align(
  request: Request,
  check: () => ReturnType<typeof compare>,
  switchTo: (id: string) => Promise<Response>,
) {
  const body = await boundedJson(new Response(request.body, { headers: request.headers }), 4096);
  if (!isRecord(body) || body.target !== GAME_PRODUCT || Object.keys(body).length !== 1)
    return failure(400);
  let { state, target } = await check();
  if (state === "workspace_mismatch" && target) {
    try {
      const response = await switchTo(target);
      if (response.status === 403 || response.status === 404) {
        await response.body?.cancel();
        return rejected(state);
      }
      if (!(await confirmed(response))) return rejected("unavailable");
      state = (await check()).state;
      if (state !== "matched" && state !== "unavailable")
        return Response.json({ state }, { status: 403, headers: privateHeaders });
    } catch {
      return rejected("unavailable");
    }
  }
  return state === "matched"
    ? Response.json({ ok: true }, { headers: privateHeaders })
    : rejected(state);
}

export function laneSession(mount: MotionMount, motionService: string) {
  const host = new URL(mount.exitOrigin).host;
  const retry = !mount.production;
  return async (request: Request, service: string | undefined, local: string, send: Send) => {
    const url = new URL(request.url);
    const method = request.method;
    const fullLogout = !service && local === "/logout";
    if (!service && (url.search || method !== (fullLogout ? "POST" : "GET"))) return failure(404);
    if (url.host !== host) return failure(403);
    const overrides = [...request.headers.keys()].filter((name) => name.endsWith("-workspace-id"));
    for (const name of overrides) request.headers.delete(name);
    if (service && publicService(service, method)) {
      request.headers.delete("cookie");
      if (!externalProtocol(service, method)) request.headers.delete("authorization");
      if (service === runtimeConfig) return "runtime" as const;
      return;
    }
    const login =
      method === "GET" &&
      (service === "/auth/login" ||
        service === "/auth/callback" ||
        service === "/auth/silent-complete");
    const authorize = service === "/oauth/authorize" && method === "GET";
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    const write = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (
      !login &&
      !authorize &&
      (((write || origin !== null) && origin !== mount.exitOrigin) ||
        (site !== null && site !== "same-origin" && (write || site !== "none")))
    )
      return failure(403);
    const game = laneCookies(request.headers, false);
    const motion = laneCookies(request.headers, true);
    if (!game || !motion) return failure(400);
    request.headers.delete("authorization");
    if (motion.all) request.headers.set("cookie", motion.all);
    else request.headers.delete("cookie");
    if (login) return;
    function endpoint(base: string, path: string, cookie: string, body?: string) {
      const post = path !== "/auth/me";
      return new Request(base.replace(/\/+$/u, "") + path, {
        method: post ? "POST" : "GET",
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
        headers: {
          host,
          "x-forwarded-host": host,
          "x-forwarded-proto": "https",
          accept: "application/json",
          ...(cookie && { cookie }),
          ...(post && { origin: mount.exitOrigin, "sec-fetch-site": "same-origin" }),
          ...(body && { "content-type": "application/json" }),
        },
        ...(body && { body }),
      });
    }
    const motionLogout = () => endpoint(motionService, "/auth/logout", motion.all);
    if (mount.studio) {
      if (fullLogout)
        return logout(send, undefined, motionLogout, motion, mount.servicePrefix, false);
      try {
        const owner =
          motion.present &&
          (await readSession(send, endpoint(motionService, "/auth/me", motion.session)));
        if (!service) return rejected(owner ? "matched" : "motion_signed_out", true);
        if (owner) return;
        if (method === "GET" || method === "HEAD") {
          request.headers.delete("cookie");
          if (service === "/api/motion/runtime-config") return "runtime" as const;
          if (templateMedia.test(service)) return "guest-media" as const;
        }
        return rejected("motion_signed_out");
      } catch {
        return rejected("unavailable");
      }
    }
    if (fullLogout)
      return logout(
        send,
        endpoint(mount.gameService, "/auth/logout", game.all),
        motionLogout,
        motion,
        mount.mountBase,
        retry,
      );
    const check = () =>
      compare(
        send,
        game.present ? endpoint(mount.gameService, "/auth/me", game.session) : undefined,
        motion.present ? endpoint(motionService, "/auth/me", motion.session) : undefined,
      );
    if (service === switchPath) {
      if (method !== "POST" || url.search) return failure(400);
      return align(request, check, (id) =>
        send(
          endpoint(motionService, switchPath, motion.session, JSON.stringify({ workspaceId: id })),
        ),
      );
    }
    const { state } = await check();
    if (!service) return rejected(state, true);
    if (
      state === "game_signed_out" &&
      (method === "GET" || method === "HEAD") &&
      templateMedia.test(service)
    ) {
      request.headers.delete("cookie");
      return "guest-media" as const;
    }
    if (service === "/auth/logout") {
      if (
        method !== "POST" ||
        url.search ||
        request.headers.has("transfer-encoding") ||
        ![null, "0"].includes(request.headers.get("content-length"))
      )
        return failure(400);
      if (state !== "account_mismatch" && state !== "workspace_mismatch")
        return state === "matched" ? failure(403) : rejected(state);
      return logout(send, undefined, motionLogout, motion, mount.mountBase, retry);
    }
    if (state === "matched") return;
    if (authorize && state !== "unavailable") {
      const query = new URLSearchParams({ authorizeReturnTo: url.pathname + url.search });
      return new Response(null, {
        status: 302,
        headers: { ...privateHeaders, Location: mount.mountBase + "?" + query },
      });
    }
    return rejected(state);
  };
}
