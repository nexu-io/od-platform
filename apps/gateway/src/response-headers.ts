import type { HttpBindings } from "@hono/node-server";
import { isInAppPath } from "@opendesignai/contracts";
import type { MiddlewareHandler } from "hono";
import { CAMPAIGNS_PATH } from "../../../registry/campaign-schema.ts";
import { isPrPreviewHost, isPrPreviewPath } from "../../../registry/pr-preview.ts";
import {
  DESIGN_MACHINE_FRAME_PREFIX,
  designMachineApiPath,
  designMachineRoute,
} from "../../../registry/design-test-machine.ts";
import { ogsdApi, ogsdDual } from "../../../registry/ogsd-game.ts";
import { serviceEndpoint } from "../../../registry/service-endpoint.ts";
import { IMMUTABLE_ASSET_CACHE } from "../../../registry/shell-assets.ts";
import { isGameLocale } from "./game-oidc-routes.ts";
import { isFixedCatalogueRead, isGameCatalogueRead } from "./game-catalogue.ts";
import { designCatalogRead, isDesignTestHost } from "./design-test.ts";

const HSTS = "Strict-Transport-Security";
const REPORT = "Content-Security-Policy-Report-Only";
const ANCESTORS = "frame-ancestors 'none'";
const RESTRICTED = `default-src 'none'; ${ANCESTORS}; base-uri 'none'; form-action 'none'`;
const IDENTITY = /^\/(?:auth|oauth|connect|login|__od\/session)(?:\/|$)/iu;
const API = /^\/(?:api|motion-api|mcp|__od|healthz|readyz)(?:\/|$)/iu;

function transportPolicy(headers: Headers, secure: boolean) {
  if (!secure) {
    headers.delete(HSTS);
    return;
  }
  const current = headers.get(HSTS) ?? "";
  const ages = current
    .split(";")
    .map((part) => part.trim())
    .filter((part) => /^max-age\b/iu.test(part));
  const age = /^max-age\s*=\s*(?:"(\d+)"|(\d+))$/iu.exec(ages[0] ?? "");
  if (current.includes(",") || ages.length !== 1 || !age || Number(age[1] ?? age[2]) < 300)
    headers.set(HSTS, "max-age=300");
}

function designFrame(request: Request) {
  if (!isDesignTestHost(request)) return false;
  const url = new URL(request.url);
  const projects = designMachineApiPath("projects/");
  url.protocol = "https:";
  return (
    (url.pathname.startsWith(DESIGN_MACHINE_FRAME_PREFIX) ||
      (url.pathname.startsWith(projects) &&
        /^[^/]+\/preview\//u.test(url.pathname.slice(projects.length)))) &&
    designMachineRoute(url, request.method) === "design"
  );
}

function mediaType(headers: Headers) {
  return headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
}

function isDocument(mime: string | undefined) {
  return mime === "text/html" || mime === "application/xhtml+xml";
}

export function proxyResource(request: Request, forward: () => Promise<Response>) {
  const path = new URL(request.url).pathname;
  const readable = request.method === "GET" || request.method === "HEAD";
  return readable && !API.test(path) && /\.x?html?$/iu.test(path)
    ? proxyDocument(request, forward)
    : forward();
}

export async function proxyDocument(request: Request, forward: () => Promise<Response>) {
  // An edge can reuse the cached release header when identical upstream HTML returns 304.
  request.headers.delete("If-None-Match");
  request.headers.delete("If-Modified-Since");
  const response = await forward();
  if (response.status === 304)
    return new Response(null, { status: 502, headers: { "Cache-Control": "no-store" } });
  if ((response.ok || response.status >= 400) && isDocument(mediaType(response.headers))) {
    response.headers.delete("ETag");
    response.headers.delete("Last-Modified");
    if (response.headers.get("Cache-Control") !== "no-store")
      response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

function responsePolicy(
  url: URL,
  path: string,
  { status, headers }: Response,
  request: Request,
  silent: string | undefined,
  gameOidc = false,
  design = false,
) {
  const { method } = request;
  const preview = isPrPreviewHost(url) || isPrPreviewPath(path);
  const identity = IDENTITY.test(path) || path === silent;
  const mime = mediaType(headers);
  const document = isDocument(mime);
  const release =
    path.startsWith("/__od/") && headers.get("Cache-Control") === IMMUTABLE_ASSET_CACHE;
  const api =
    isGameCatalogueRead(method, url.pathname) ||
    isFixedCatalogueRead(method, url.pathname) ||
    (API.test(path) && !release) ||
    mime === "text/event-stream";
  const sensitive = preview || identity || headers.has("Set-Cookie") || Boolean(url.search);
  const error = status >= 400;
  const dictionary =
    gameOidc &&
    status === 200 &&
    mime === "application/json" &&
    isGameLocale(url, method) &&
    headers.get("Cache-Control") === IMMUTABLE_ASSET_CACHE;

  headers.set("X-Content-Type-Options", "nosniff");
  if (sensitive) headers.set("Referrer-Policy", "no-referrer");
  else if (
    !["no-referrer", "same-origin", "strict-origin"].includes(
      headers.get("Referrer-Policy")?.toLowerCase() ?? "",
    )
  )
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (sensitive || document || (api && path !== CAMPAIGNS_PATH && !dictionary) || error)
    headers.set("Cache-Control", "private, no-store");
  if (document || identity || api || error || preview || method === "OPTIONS") {
    const embedded =
      !preview &&
      !error &&
      (method === "GET" || method === "HEAD") &&
      headers.get("X-Frame-Options")?.toUpperCase() !== "DENY" &&
      (url.pathname === silent ||
        (design
          ? headers.get("X-Frame-Options") === "SAMEORIGIN" &&
            (/^\/api\/design\/__od_frame\/[a-f0-9]{64}\/index\.html$/u.test(url.pathname) ||
              (method === "GET" &&
                mime === "text/html" &&
                designCatalogRead(url.pathname) === "preview"))
          : designFrame(request)));
    headers.set("X-Frame-Options", embedded ? "SAMEORIGIN" : "DENY");
    const policy = embedded ? "frame-ancestors 'self'" : document ? ANCESTORS : RESTRICTED;
    if (!headers.get(REPORT)?.includes(policy)) headers.append(REPORT, policy);
  }
}

export function responseHeaders(
  hosts: ReadonlySet<string>,
  auth = "/auth",
  gameOidc = false,
  servicePrefix?: string,
  ogsdGame = false,
  design = false,
): MiddlewareHandler<{ Bindings: HttpBindings }> {
  const silent = serviceEndpoint(auth, "silent-complete", isInAppPath);
  return async (c, next) => {
    await next();
    const url = new URL(c.req.url);
    if (!hosts.has(url.hostname.replace(/\.$/u, ""))) return;
    const socket = c.env?.incoming?.socket;
    const secure =
      url.protocol === "https:" &&
      (!socket || ("encrypted" in socket && socket.encrypted === true));
    transportPolicy(c.res.headers, secure);
    if (servicePrefix && url.pathname.startsWith(servicePrefix + "/")) {
      url.pathname = url.pathname.slice(servicePrefix.length);
      responsePolicy(url, url.pathname, c.res, c.req.raw, "/auth/silent-complete");
      return;
    }
    if (ogsdGame && url.pathname.startsWith(ogsdDual + ogsdApi + "/")) {
      responsePolicy(url, url.pathname.slice(ogsdDual.length), c.res, c.req.raw, silent);
      return;
    }
    const gameSilent = gameOidc && url.pathname === "/auth/game/silent-complete";
    responsePolicy(
      url,
      c.req.path,
      c.res,
      c.req.raw,
      gameSilent ? url.pathname : silent,
      gameOidc,
      design,
    );
  };
}
