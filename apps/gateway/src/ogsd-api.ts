import { studioCoverPath } from "./studio-game-cover.ts";
import { studioGame } from "../../../registry/studio.ts";
import { testServices } from "./rehearsal.ts";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import {
  dualGamePath,
  gameBillingPath,
  ogsdApi,
  ogsdDual,
  ogsdOrigin,
} from "../../../registry/ogsd-game.ts";
import { isRecord } from "../../../registry/motion-delivery.ts";
import type { GatewayOptions } from "./app.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { clientIp } from "./game-full-site.ts";
import { allowsGuest, lookupIdentity, readIdentity, upstreamHeaders } from "./game-oidc.ts";
import { gameInput } from "./game-oidc-input.ts";
import { gameResponse, gameTarget } from "./game-oidc-routes.ts";
import { boundedJson, failure, ownerMismatch } from "./game-session-response.ts";
import { laneCookies } from "./lane-cookies.ts";
import { laneGame } from "./ogsd.ts";

import { productionOrigin, productionPreview } from "../../../registry/production-site.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
const summary = "/auth/me";
const billing = "/motion-api/account/summary";
const runtime = "/cloud-api/games/runtime-config";
const tickets = "/cloud-api/super-agent/uploads/tickets";

function route(url: URL, method: string, paired: boolean, cover: boolean) {
  const dual = url.pathname.startsWith(ogsdDual + "/");
  if (dual && !paired) return;
  if (dual) url.pathname = url.pathname.slice(ogsdDual.length);
  if (url.pathname === gameBillingPath)
    return method === "GET" && dual === paired ? billing : undefined;
  if (!url.pathname.startsWith(ogsdApi + "/") || dual !== dualGamePath(url.pathname)) return;
  const path = url.pathname.slice(ogsdApi.length);
  if (method === "GET" && path === "/account/summary") return summary;
  if (method === "POST" && path === "/account/workspaces/switch") return "/motion-api" + path;
  if (/^\/(?:model-catalog|games\/model-preview-ticket)(?:\/|$)/u.test(path)) return;
  if ((method === "GET" || method === "HEAD") && !path.startsWith("/games/locales/")) {
    const [, publication, extension] = playImagePath.exec(path) ?? [];
    if (extension && (method === "GET" || publication || cover))
      return {
        target: "/cloud-api" + path,
        type: "image/" + (extension === "jpg" ? "jpeg" : extension),
      };
  }
  return gameTarget(url, method);
}

const playImagePath =
  /^\/games\/[\w~-]+\/play\/(?:~t\/[\w-]+(?:\.[\w-]+)?\/)?(?:\.publication\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(webp|png|jpe?g|gif|avif)$/u;

async function playImage(response: Response, type: string) {
  const media = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (response.status !== 200 || media !== type || response.headers.has("location")) {
    await response.body?.cancel();
    return failure(response.status >= 400 ? response.status : 502);
  }
  return new Response(response.body, {
    headers: {
      "content-type": type,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

async function checkedResponse(
  response: Response,
  target: string,
  settings: { preview: string; storage: string | undefined; bucket: string },
  guest?: URLSearchParams,
) {
  const result = await gameResponse(response, target, guest, settings.preview);
  if (!result.ok || (target !== runtime && target !== tickets)) return result;
  const data = await boundedJson(result, 65536);
  if (!isRecord(data)) return failure(502);
  if (target === runtime && data.previewOrigin !== settings.preview) return failure(502);
  if (target === tickets) {
    const url = typeof data.uploadUrl === "string" && URL.parse(data.uploadUrl);
    if (
      !url ||
      url.origin !== settings.storage ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(settings.bucket)
    )
      return failure(502);
  }
  return Response.json(data, {
    status: result.status,
    headers: { "cache-control": "private, no-store" },
  });
}

export function ogsdApiHandler(options: GatewayOptions, timeout: number) {
  const paired = options.productionGame !== "standalone";
  const test = options.productionGame && options.deployment === "test";
  const origin =
    options.studioOrigin ??
    (options.productionGame
      ? test
        ? testServices(options.testTarget).origin
        : productionOrigin
      : (options.mount?.exitOrigin ?? ogsdOrigin));
  const host = new URL(origin).host;
  const settings =
    options.productionGame && !test
      ? {
          ...services,
          preview: productionPreview,
          storage: options.shellHeaders?.gameStorageOrigin,
          bucket: "/",
        }
      : test || options.mount?.testOverlay
        ? testServices(options.testTarget)
        : laneGame;
  const send = options.fetch ?? fetchWithHost;
  const lookup = (request: Request) => lookupIdentity(send, request);
  return async (c: Context<{ Bindings: HttpBindings }>) => {
    const incoming = c.env?.incoming;
    const request = c.req.raw;
    const { method, headers } = request;
    const url = new URL(request.url);
    const incomingPath = incoming?.url?.split("?", 1)[0] ?? "";
    const cover =
      !!options.studioOrigin &&
      options.testTarget === "sm" &&
      studioCoverPath(incomingPath, method) === url.pathname;
    const originalPath = options.studioOrigin
      ? studioGame.serviceBase + url.pathname.slice(ogsdApi.length)
      : url.pathname;
    if (
      url.host !== host ||
      (incoming &&
        ((!options.studioOrigin && incoming.headersDistinct.host?.[0] !== host) ||
          (!cover && incomingPath !== originalPath) ||
          ["host", "origin", "cookie", "sec-fetch-site"].some(
            (key) => (incoming.headersDistinct[key]?.length ?? 0) > 1,
          )))
    )
      return failure(403);
    const operation = route(url, method, paired, cover);
    if (!operation) return failure(404);
    const { target, type } =
      typeof operation === "string" ? { target: operation, type: undefined } : operation;
    const dual = paired && dualGamePath(url.pathname);
    const locale = target.startsWith("/cloud-api/games/locales/");
    const write = method !== "GET" && method !== "HEAD";
    if (headers.has("content-encoding") || headers.has("x-od-game-assertion")) return failure(400);
    if (
      !locale &&
      (((write || headers.has("origin")) && headers.get("origin") !== origin) ||
        (headers.has("sec-fetch-site") && headers.get("sec-fetch-site") !== "same-origin"))
    )
      return failure(403);
    const game = laneCookies(locale ? new Headers() : headers, false);
    const motion = dual ? laneCookies(headers, true) : undefined;
    if (!game || (dual && !motion)) return failure(400);
    const guestPlay =
      options.studioOrigin && !headers.has("x-od-game-user") && !headers.has("x-od-game-workspace");
    const anonymous =
      locale ||
      (type && !game.present) ||
      ((!write || guestPlay) &&
        allowsGuest(method, target, { hasGame: game.present, hasMotion: false }, url.searchParams));
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeout);
    const signal = AbortSignal.any([deadline.signal, request.signal]);
    try {
      if (!anonymous) {
        if (!game.present) return failure(401);
        if (motion && !motion.present && (target !== billing || motion.hasSessionCookie))
          return failure(401);
        const owner = await readIdentity(lookup, settings.service, game.session, signal, host);
        if (owner instanceof Response) return owner;
        const { user, activeWorkspaceId, workspaces, role } = owner.value;
        if (
          !isRecord(user) ||
          typeof user.id !== "string" ||
          !user.id ||
          !Array.isArray(workspaces)
        )
          return failure(403);
        if (target === summary) {
          const active: unknown = workspaces.find(
            (entry: unknown) => isRecord(entry) && entry.id === activeWorkspaceId,
          );
          if (!isRecord(active)) return failure(403);
          return Response.json(
            {
              ...owner.value,
              activeWorkspace: { ...active, role },
              billing: undefined,
              upgradeHandoffEnabled: undefined,
            },
            { headers: { "cache-control": "private, no-store" } },
          );
        }
        if (motion?.present) {
          const peer = await readIdentity(lookup, settings.motion, motion.session, signal, host);
          if (peer instanceof Response) return peer;
          if (peer.account !== owner.account) return ownerMismatch("account_mismatch");
          if (peer.workspace !== owner.workspace) return ownerMismatch("workspace_mismatch");
        }
        if (write || dual || target === billing) {
          if (headers.get("x-od-game-user") !== encodeURIComponent(user.id))
            return ownerMismatch("account_mismatch");
          if (headers.get("x-od-game-workspace") !== encodeURIComponent(String(activeWorkspaceId)))
            return ownerMismatch("workspace_mismatch");
        }
      }
      const body = await gameInput(target, request, signal);
      if (body instanceof Response) return body;
      const forwarded = upstreamHeaders(
        anonymous ? "" : game.session,
        locale ? undefined : headers,
        host,
      );
      const ip = incoming && options.ogsdTrusted && clientIp(incoming, options.ogsdTrusted);
      if (ip) {
        forwarded.set("x-forwarded-for", ip);
        forwarded.set("x-real-ip", ip);
        const country = headers.get("cf-ipcountry");
        if (target === runtime && country && /^[A-Z]{2}$/u.test(country))
          forwarded.set("cf-ipcountry", country);
      }
      const response = await send(
        new Request(settings.service + target + url.search, {
          method,
          headers: forwarded,
          redirect: "manual",
          signal,
          ...(body && { body, duplex: "half" }),
        }),
      );
      if (type) return await playImage(response, type);
      return await checkedResponse(
        response,
        target,
        settings,
        anonymous ? url.searchParams : undefined,
      );
    } catch {
      return failure(deadline.signal.aborted ? 504 : 502);
    } finally {
      clearTimeout(timer);
    }
  };
}
