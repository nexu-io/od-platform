import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import type { IncomingMessage } from "node:http";
import { designSite, designSites } from "../../../registry/design-delivery.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import session from "../../../registry/game-session.json" with { type: "json" };
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { fixedGame } from "./game-mount.ts";
import { checkedRoute } from "./game-full-site-route.ts";
import {
  MOTION_PRODUCT,
  TEST_APP_ARCHIVE_PREFIX,
  isReleaseFile,
} from "../../../registry/motion-delivery.ts";
import type { GatewayOptions } from "./app.ts";
import { designBoundHeaders } from "./design-assertion.ts";
import { DESIGN_PRODUCT, designPaths, isDesignTestHost, isDesignTestPath } from "./design-test.ts";
import { readIdentity } from "./game-oidc.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { trustedTransport } from "./game-session-request.ts";
import { failure, jsonMedia, ownerMismatch } from "./game-session-response.ts";
import { noteProxyTarget, noteUpstreamResponse } from "./request-observation.ts";

type GatewayContext = Context<{ Bindings: HttpBindings }>;
const api = "/api/design";
const loopback = /^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/u;
const frame = /^\/__od_frame\/([a-f0-9]{64})\/(.+)$/u;
const reads = new Set([
  "/auth/session",
  "/auth/me",
  "/api/workspace/context",
  "/api/workspace/directory",
  "/api/workspace/billing",
  "/api/workspace/members/console",
  "/api/workspace/billing/preflight",
  "/api/workspace/billing/request-concurrency",
  "/api/design/templates",
  "/api/design/trash",
]);
const operations = [
  /^POST \/auth\/logout$/u,
  /^PUT \/api\/workspace\/active$/u,
  /^GET \/api\/design\/projects\/[\w-]+(?:\/(?:state|versions|file|export|comments|publication))?$/u,
  /^(?:GET|HEAD) \/api\/design\/projects\/[\w-]+\/comments\/[\w-]+\/preview$/u,
  /^(?:GET|POST) \/api\/design\/workspaces\/[\w-]+\/projects$/u,
  /^POST \/api\/design\/projects\/[\w-]+\/(?:snapshot|versions\/[\w-]+\/restore|fork|move|trash|restore|delete|comments|publication)$/u,
  /^PATCH \/api\/design\/projects\/[\w-]+\/visibility$/u,
  /^(?:PATCH|DELETE) \/api\/design\/projects\/[\w-]+\/comments\/[\w-]+$/u,
  /^POST \/api\/workspaces\/[\w-]+\/archives\/(?:tokens|tokens\/revoke|negotiate|finalize)$/u,
  /^PUT \/api\/workspaces\/[\w-]+\/archives\/blobs\/[a-f0-9]{64}$/u,
  /^DELETE \/api\/workspaces\/[\w-]+\/archives\/projects\/[\w-]+$/u,
];

function localOperation(path: string, method: string) {
  if (method === "PATCH" && /^\/api\/design\/projects\/[\w-]+$/u.test(path)) return "rename";
  if (method !== "GET") return;
  if (path === "/api/analytics/config") return "data";
  if (path === "/api/design/design-systems") return "data";
  const [, kind, id, suffix] =
    /^\/api\/design\/(design-systems|templates)\/([a-zA-Z0-9][\w.-]{0,127})(.*)$/u.exec(path) ?? [];
  if (!id || id.includes("..")) return;
  if (kind === "templates") return suffix === "/preview" ? "preview" : undefined;
  if (!suffix) return "data";
  if (/^\/preview\/(?:colors|typography|spacing|components)\.html$/u.test(suffix)) return "preview";
}

function permitted(path: string, method: string) {
  return (
    (method === "GET" && reads.has(path)) || operations.some((op) => op.test(method + " " + path))
  );
}

function unambiguousJson(bytes: Buffer) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    JSON.parse(text);
    const fields = new Set<string>();
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "{" || c === "[") depth++;
      if (c === "}" || c === "]") depth--;
      if (c !== '"') continue;
      const start = i;
      while (text[++i] !== '"') if (text[i] === "\\") i++;
      if (depth !== 1) continue;
      const end = i + 1;
      while (/\s/u.test(text[i + 1] ?? "")) i++;
      if (text[i + 1] !== ":") continue;
      const name: string = JSON.parse(text.slice(start, end));
      if (/^(?:_?method|x-http-method-override)$/iu.test(name) || fields.has(name)) return false;
      fields.add(name);
    }
    return true;
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    return false;
  }
}

function body(req: IncomingMessage, binary: boolean, timeout: number) {
  const limit = (binary ? 100 : 16) * 1024 * 1024;
  const type = req.headers["content-type"];
  if (!binary && type && !jsonMedia.test(type)) return failure(415);
  if (Number(req.headers["content-length"]) > limit) return failure(413);
  const parts: Buffer[] = [];
  let length = 0;
  return new Promise<Buffer<ArrayBuffer> | Response>((resolve) => {
    const timer = setTimeout(() => finish(failure(408)), timeout);
    function finish(result: Buffer<ArrayBuffer> | Response) {
      clearTimeout(timer);
      req.off("data", chunk);
      req.off("end", end);
      req.off("error", abort);
      req.off("aborted", abort);
      if (!req.complete) req.resume();
      resolve(result);
    }
    function abort() {
      finish(failure(400));
    }
    function chunk(data: Buffer) {
      if (!Buffer.isBuffer(data)) return abort();
      length += data.length;
      if (length > limit) return finish(failure(413));
      parts.push(data);
    }
    function end() {
      if (req.rawTrailers.length) return abort();
      if (length && !binary && !type) return finish(failure(415));
      const bytes = Buffer.concat(parts, length);
      if (length && !binary && !unambiguousJson(bytes)) return abort();
      finish(bytes);
    }
    if (req.destroyed || req.readableEnded) return abort();
    req.once("error", abort);
    req.once("aborted", abort);
    req.once("end", end);
    req.on("data", chunk);
  });
}

function safeResponse(
  response: Response,
  asset: string | undefined,
  preview?: string,
  catalogPreview = false,
) {
  if (
    (response.status >= 300 && response.status < 400 && response.status !== 304) ||
    response.headers.has("content-encoding")
  ) {
    void response.body?.cancel().catch(() => undefined);
    return failure(502);
  }
  const headers = new Headers({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
  });
  for (const name of [
    "content-type",
    "content-disposition",
    "content-length",
    "content-range",
    "accept-ranges",
    "etag",
    "last-modified",
    "retry-after",
  ]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!asset && /(?:script|css|wasm)(?:;|$)/iu.test(headers.get("content-type") ?? "")) {
    headers.set("content-type", "application/octet-stream");
    headers.set("content-disposition", "attachment");
  }
  const html = response.ok && /^text\/html(?:;|$)/iu.test(headers.get("content-type") ?? "");
  if (catalogPreview && html) {
    headers.set("x-frame-options", "SAMEORIGIN");
    headers.set(
      "content-security-policy",
      "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    );
    return new Response(response.body, { status: response.status, headers });
  }
  const trusted = asset === "index.html" && html;
  headers.set("x-frame-options", trusted ? "SAMEORIGIN" : "DENY");
  const extra = preview ? " " + preview : "";
  headers.set(
    "content-security-policy",
    trusted
      ? "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' blob:" +
          extra +
          "; connect-src 'self'" +
          extra +
          "; frame-ancestors 'self'; base-uri 'none'; object-src 'none'; form-action 'none'"
      : "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  return new Response(response.body, { status: response.status, headers });
}

const tracertId = /^[A-Za-z0-9._-]{1,256}$/u;
const traceHeaders = Object.entries({
  traceparent: /^00-(?!0{32})[a-f0-9]{32}-(?!0{16})[a-f0-9]{16}-[a-f0-9]{2}$/u,
  "x-request-id": /^[A-Za-z0-9._-]{1,128}$/u,
  "x-tracert-session-id": tracertId,
  "x-tracert-anonymous-id": tracertId,
});

function forwardTrace(fields: IncomingMessage["headersDistinct"], headers: Headers) {
  for (const [name, pattern] of traceHeaders) {
    const values = fields[name];
    if (values?.length === 1 && values[0] && pattern.test(values[0])) headers.set(name, values[0]);
  }
}

const singleHeaders = [
  "host",
  "origin",
  "cookie",
  "sec-fetch-site",
  "x-forwarded-proto",
  "content-length",
  "transfer-encoding",
  "authorization",
  "content-encoding",
  "cf-access-jwt-assertion",
  ...designBoundHeaders,
];

function validRequest(req: IncomingMessage, request: Request, url: URL) {
  const forbidden = [
    "x-od-design-assertion",
    "x-od-game-assertion",
    "x-http-method-override",
    "x-method-override",
    "trailer",
    "x-http-method",
    "x-workspace-id",
    "content-encoding",
    "x-internal-api-token",
    "x-od-user-id",
    "x-od-workspace-role",
    "x-dev-user-id",
    "x-dev-workspace-id",
  ];
  const fields = req.headersDistinct;
  return (
    req.method === request.method &&
    req.url === url.pathname + url.search &&
    url.pathname.startsWith(api + "/") &&
    !/[^!-~]|[#\\]|%(?![a-f\d]{2})/iu.test(req.url) &&
    !url.pathname.includes("//") &&
    !forbidden.some((name) => fields[name]) &&
    singleHeaders.every((name) => (fields[name]?.length ?? 0) <= 1) &&
    (!fields["sec-fetch-site"] || fields["sec-fetch-site"][0] === "same-origin") &&
    [...url.searchParams.keys()].every(
      (key) => key && !/^(?:_?method|x-http-method-override)$/iu.test(key),
    )
  );
}

async function identity(
  options: GatewayOptions,
  c: GatewayContext,
  cookie: string,
  authority: string,
) {
  const shared = options.designIssuer?.site === "shared-test";
  const host = new URL(c.req.url).host;
  const send = options.fetch ?? fetchWithHost;
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(1500)]);
  async function lookup(service: string, sessionValue: string) {
    try {
      const result = await readIdentity(send, service, sessionValue, signal, host);
      return signal.aborted ? failure(503) : result;
    } catch {
      return failure(503);
    }
  }
  const primary = await lookup(authority, cookie);
  if (primary instanceof Response) return primary;
  const other = shared ? "omm_session" : "og_session";
  const pairs =
    c.env.incoming.headers.cookie
      ?.split(";")
      .map((item) => item.trim())
      .filter((item) => item.split("=", 1)[0]?.trim() === other) ?? [];
  if (!pairs.length) return primary.value;
  const service = shared
    ? overlay.motion
    : options.registry.products.find((p) => p.name === GAME_PRODUCT)?.serviceUrl;
  if (
    !service ||
    (!shared && service !== fixedGame) ||
    pairs.length !== 1 ||
    !/^o(?:g|mm)_session=[\w.~-]+$/u.test(pairs[0] ?? "")
  )
    return failure(403);
  const secondary = await lookup(service, shared ? pairs[0]! : pairs[0]!.replace(/^og_/u, "om_"));
  if (secondary instanceof Response) return secondary;
  if (secondary.account !== primary.account) return ownerMismatch("account_mismatch");
  if (secondary.workspace !== primary.workspace) return ownerMismatch("workspace_mismatch");
  return primary.value;
}

export function designCloud(options: GatewayOptions, service: string | undefined, timeout: number) {
  const { deployment, registry, designIssuer: issuer, designTest, designMachine } = options;
  const local =
    !deployment && !!service && loopback.test(service) && URL.parse(service)?.origin === service;
  const site = designSite(registry.designTestPartition);
  const shared = issuer?.site === "shared-test";
  const entry = registry.products.find((p) => p.name === DESIGN_PRODUCT);
  const motion = registry.products.find((p) => p.name === MOTION_PRODUCT)?.serviceUrl;
  const authority = shared ? overlay.service : motion;
  const frames = options.designFrames;
  const fixture = options.designLocalFrames;
  if (
    fixture !== undefined &&
    (!local || !issuer || !loopback.test(fixture) || URL.parse(fixture)?.origin !== fixture)
  )
    throw new Error("Invalid local Design frame origin");
  if (local) {
    if (
      designTest ||
      frames ||
      designMachine ||
      registry.designTestPartition ||
      registry.appDelivery?.includes(DESIGN_PRODUCT) ||
      options.mount ||
      options.appArchive ||
      options.appStore ||
      (issuer &&
        (issuer.site !== "local" ||
          !motion ||
          !loopback.test(motion) ||
          URL.parse(motion)?.origin !== motion)) ||
      !!issuer !== (entry?.features?.platformSession === true)
    )
      throw new Error("Invalid local Design composition");
  } else if (
    issuer ||
    site ||
    designSites.some(
      (s) => service && new URL(s.service).hostname === URL.parse(service)?.hostname,
    ) ||
    entry?.features?.platformSession
  ) {
    if (
      !issuer ||
      !site ||
      issuer.site !== site.site ||
      site.service !== service ||
      deployment !== "test" ||
      !designTest ||
      designMachine ||
      !frames?.size ||
      !options.appArchive ||
      !registry.appDelivery?.includes(DESIGN_PRODUCT) ||
      entry?.features?.platformSession !== true ||
      (shared
        ? !options.sharedDesign
        : motion !== session.motionService ||
          registry.sharedSessionCookies?.motion !== "om_session")
    )
      throw new Error("Design requires isolated Test signing, frames and Access");
  } else if (
    service &&
    (deployment !== "test" || !designTest || !registry.appDelivery?.includes(DESIGN_PRODUCT))
  )
    throw new Error("Design requires the fixed Test delivery and Access verifier");
  const enabled = !!service;
  const admitted = new WeakSet<Request>();
  function eligible(c: GatewayContext) {
    const request = c.req.raw;
    const url = new URL(request.url);
    const incoming = c.env?.incoming;
    if (local)
      return (
        !!incoming &&
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(incoming.socket.remoteAddress ?? "") &&
        loopback.test(url.origin) &&
        incoming.headersDistinct.host?.length === 1 &&
        (issuer ||
          !request.headers.has("origin") ||
          request.headers.get("origin") === url.origin ||
          (request.headers.get("origin") === "null" &&
            /^\/api\/design\/api\/projects\/[^/]+\/preview\//u.test(url.pathname))) &&
        (!issuer || url.origin === issuer.origin) &&
        !incoming.headersDistinct["x-forwarded-host"] &&
        !incoming.headersDistinct["x-forwarded-proto"] &&
        incoming.headers.host === url.host
      );
    if (!issuer) return isDesignTestHost(request);
    return (
      !!incoming &&
      incoming.headersDistinct.host?.length === 1 &&
      incoming.headers.host === new URL(issuer.origin).host &&
      url.host === incoming.headers.host &&
      (!incoming.headersDistinct["x-forwarded-proto"] ||
        (incoming.headersDistinct["x-forwarded-proto"].length === 1 &&
          incoming.headers["x-forwarded-proto"] === "https")) &&
      (shared
        ? incoming.headers["x-forwarded-proto"] === "https"
        : trustedTransport(incoming, request))
    );
  }
  async function admit(c: GatewayContext) {
    const request = c.req.raw;
    if (!enabled || !eligible(c)) return false;
    if (admitted.has(request)) return true;
    try {
      if (!local && !(await designTest?.(request))) return false;
    } catch {
      console.warn("Design Access verification unavailable");
      return false;
    }
    admitted.add(request);
    return true;
  }
  function invalid(target?: string) {
    if (!target || (!local && !issuer)) return false;
    const route = checkedRoute(
      target,
      [],
      (path) => (isDesignTestPath(path) ? "design" : "other"),
      designPaths,
    );
    return route === "invalid" || route === "too-long";
  }
  let reserved = 0;
  async function forward(c: GatewayContext) {
    const incoming = c.env?.incoming;
    const request = c.req.raw;
    const { method } = request;
    const url = new URL(request.url);
    if (!incoming || !validRequest(incoming, request, url) || !service) return failure(400);
    const path = url.pathname.slice(api.length);
    const target = path + url.search;
    const asset = frame.exec(path);
    const read = method === "GET" || method === "HEAD";
    const version = asset && frames?.get(asset[1]!);
    if (asset && (!read || !isReleaseFile(asset[2]) || (local ? !fixture : !version)))
      return failure(404);
    const operation = local && localOperation(path, method);
    if (!asset && !operation && !permitted(path, method)) return failure(404);
    if (!issuer || !authority) return failure(403);
    const binary = method === "PUT" && path.includes("/archives/blobs/");
    if (
      read &&
      (incoming.headers["transfer-encoding"] || Number(incoming.headers["content-length"]) > 0)
    )
      return failure(400);
    let size = 0;
    let bytes = Buffer.alloc(0);
    async function readBytes() {
      const quota = binary ? 100 : 16;
      if (reserved + quota > 128) return failure(429);
      size = quota;
      reserved += quota;
      const value = await body(incoming, binary, Math.min(timeout, 30_000));
      if (value instanceof Response) return value;
      bytes = value;
      return value;
    }
    const deadline = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (asset && !local && options.appArchive) {
        const key =
          "/" +
          TEST_APP_ARCHIVE_PREFIX +
          "design/" +
          version +
          "/frames/" +
          asset[1] +
          "/" +
          asset[2];
        const result = await options.appArchive(
          new Request("http://archive.invalid" + key, { method, signal: request.signal }),
          key,
        );
        return safeResponse(result, asset[2], options.shellHeaders?.designPreviewOrigin);
      }
      const outgoing = asset
        ? new Headers({ "x-forwarded-host": url.host, "x-forwarded-proto": "http" })
        : await issuer.issue({
            headersDistinct: incoming.headersDistinct,
            lookup: (cookie) => identity(options, c, cookie, authority),
            method,
            target,
            bytes: read ? bytes : readBytes,
          });
      if (outgoing instanceof Response) {
        if (!incoming.complete) c.env.outgoing.shouldKeepAlive = false;
        return outgoing;
      }
      if (local && !asset) forwardTrace(incoming.headersDistinct, outgoing);
      timer = setTimeout(() => deadline.abort(), timeout);
      const signal = AbortSignal.any([request.signal, deadline.signal]);
      const upstream = new Request(asset ? fixture + api + target : service + target, {
        method,
        headers: outgoing,
        signal,
        redirect: "manual",
        ...(bytes.length && { body: bytes }),
      });
      noteProxyTarget(c, DESIGN_PRODUCT);
      const result = await (options.fetch ?? fetchWithHost)(upstream);
      noteUpstreamResponse(c, result);
      return safeResponse(
        result,
        asset?.[2],
        options.shellHeaders?.designPreviewOrigin,
        operation === "preview",
      );
    } catch {
      noteUpstreamResponse(c, null);
      return failure(deadline.signal.aborted ? 504 : 502);
    } finally {
      clearTimeout(timer);
      reserved -= size;
    }
  }
  return {
    enabled,
    local,
    admitted,
    eligible,
    admit,
    invalid,
    forward: issuer ? forward : undefined,
  };
}
