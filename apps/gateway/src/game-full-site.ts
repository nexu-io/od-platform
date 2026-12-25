import { desktopTemplate, privilegeHeader, sendDesktopPage } from "./desktop-privilege.ts";
import {
  siteMount,
  serviceRoute,
  passthroughOnly,
  productionRoute,
  type ProductionSite,
} from "./production-route.ts";
import {
  ServerResponse,
  maxHeaderSize,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from "node:http";
import { upstreamTransport } from "./service-upstreams.ts";
import { restrictCaching } from "./studio-passthrough.ts";
import { isIP, SocketAddress, type BlockList, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { proxyRanges, type readGameFullSite } from "./env.ts";
import { acceptsHtml } from "./shell.ts";
import { gameStudioPath } from "../../../registry/ogsd-game.ts";
import { gameFullSiteRoute } from "./game-full-site-route.ts";
import type { GatewayMetrics } from "./gateway-metrics.ts";
import { GameForwardObservation } from "./game-forward-observation.ts";
import { siteRejectionLogger } from "./site-rejection.ts";
import { identifySiteError, rawSiteError } from "./site-response.ts";
import { beginSiteRequest, noteGameForward } from "./request-observation.ts";

type Site = NonNullable<ReturnType<typeof readGameFullSite>>;
const idleMs = 3_600_000;
const connectMs = 10_000;

function endToEnd(message: IncomingMessage, isolate = false) {
  const skip = new Set([
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authorization",
    "proxy-authenticate",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);
  if (message.statusCode) skip.add("x-od-request-id");
  for (const token of message.headers.connection?.split(",") ?? [])
    skip.add(token.trim().toLowerCase());
  const headers: OutgoingHttpHeaders = Object.create(null);
  for (const [key, values] of Object.entries(message.headersDistinct))
    if (!skip.has(key) && values) headers[key] = values;
  if (isolate && Array.isArray(headers["set-cookie"]))
    headers["set-cookie"] = headers["set-cookie"].filter((line) => !motionCookie(line));
  return headers;
}

function motionCookie(pair: string) {
  return /^(?:omm_|__Secure-od-motion-)/u.test(pair.trimStart());
}

function inRange(ip: string | undefined, ranges: BlockList) {
  return ip && !ip.includes("%") && isIP(ip) && ranges.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

function canonicalIp(ip: string | undefined) {
  if (!ip || ip.includes("%")) return;
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) === 6) {
    const address = new SocketAddress({ address: ip, family: "ipv6" }).address;
    return address.replace(/^::ffff:(?=\d+\.)/u, "");
  }
}

// Additional constraint on configured proxies, from https://www.cloudflare.com/ips/ (2026-12-21).
const cloudflare = proxyRanges(
  "Cloudflare",
  [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
  ].join(","),
);

function hopClass(value: string | undefined) {
  if (value === undefined) return "missing";
  if (!value) return "empty";
  const ip = canonicalIp(value);
  if (!ip) return "malformed";
  if (ip === "0.0.0.0" || ip === "::") return "unspecified";
  const family = isIP(ip) === 6 ? "ipv6" : "ipv4";
  return inRange(ip, cloudflare) ? "cloudflare_" + family : family;
}

export function resolveClient(
  request: IncomingMessage,
  trusted: ProductionSite["trusted"],
  mode: "strict" | "passthrough" | "studio" | "ingress" = "strict",
) {
  const forwarded = request.headers["x-forwarded-for"];
  if (!trusted.length || typeof forwarded !== "string")
    return { reason: "proxy_chain", hop: "forwarded", hop_class: "missing" };
  const chain = forwarded.split(",").map((value) => value.trim());
  let candidate = request.socket.remoteAddress;
  let edge;
  for (const [index, ranges] of trusted.entries()) {
    if (!inRange(candidate, ranges))
      return {
        reason: "proxy_chain",
        hop: index === 0 ? "socket" : "proxy",
        hop_class: hopClass(candidate),
      };
    edge = candidate;
    candidate = chain.pop();
  }
  const ip = canonicalIp(candidate);
  const reported = request.headers["cf-connecting-ip"];
  const reportedIp = typeof reported === "string" ? canonicalIp(reported.trim()) : undefined;
  const matches = !!ip && reportedIp === ip;
  const valid = ip && ip !== "0.0.0.0" && ip !== "::";
  const proxy = valid ? trusted.findIndex((ranges) => inRange(ip, ranges)) : -1;
  const cfReport = reported === undefined ? "missing" : matches ? "matched" : "conflicting";
  if (
    (mode === "passthrough" || mode === "studio") &&
    trusted.length === 2 &&
    edge &&
    inRange(edge, cloudflare) &&
    (mode === "studio" || proxy === -1 || (proxy === 1 && inRange(ip, cloudflare)))
  ) {
    if (mode === "studio")
      return {
        verifiedStudioChain: true,
        observedIp: ip,
        reportedIp,
        cloudflareClient: valid && matches ? !!inRange(ip, cloudflare) : undefined,
      };
    if (valid && matches) return { ip, cloudflareClient: !!inRange(ip, cloudflare) };
    return {
      ip: canonicalIp(edge),
      reason: !valid
        ? "invalid_client"
        : reported === undefined
          ? "missing_report"
          : "conflicting_client",
      hop: "client",
      hop_class: hopClass(candidate),
      cf_report: cfReport,
      edgeFallback: true,
    };
  }
  if (mode === "studio") return { reason: "proxy_chain", hop: "proxy", hop_class: hopClass(edge) };
  if (!ip || (mode !== "ingress" && !valid))
    return {
      reason: "invalid_client",
      hop: "client",
      hop_class: hopClass(candidate),
    };
  if (mode !== "ingress" && proxy !== -1)
    return {
      reason: "proxy_range",
      hop: "client",
      hop_class: hopClass(ip),
      cf_report: cfReport,
    };
  if (reported !== undefined && !matches)
    return {
      reason: "conflicting_client",
      hop: "client",
      hop_class: hopClass(ip),
    };
  if (ip === "0.0.0.0")
    return { ip, reason: "invalid_client", hop: "client", hop_class: "unspecified" };
  return { ip };
}

export function siteClient(request: IncomingMessage, trusted: Site["trusted"]) {
  const { ingress, alb, cloudflare: edge } = trusted;
  return ingress
    ? resolveClient(request, [ingress, alb, edge], "ingress")
    : resolveClient(request, [alb, edge]);
}

export function clientIp(request: IncomingMessage, trusted: Site["trusted"]) {
  return siteClient(request, trusted).ip;
}

const proxyHeaders = new Set([
  "forwarded",
  "expect",
  "cf-connecting-ip",
  "cf-connecting-ipv6",
  "cf-pseudo-ipv4",
  "true-client-ip",
  "x-original-host",
  "x-od-public-origin",
  "x-host",
  "x-client-ip",
  "x-real-ip",
  "x-original-forwarded-for",
  "x-cluster-client-ip",
  "x-proxyuser-ip",
  "x-original-url",
  "x-rewrite-url",
]);

export function proxyHeader(key: string) {
  return key.startsWith("x-forwarded-") || proxyHeaders.has(key);
}

function positiveQuality(param: string) {
  if (!/^\s*q\s*=/u.test(param)) return true;
  const quality = param.slice(param.indexOf("=") + 1).trim();
  return /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u.test(quality) && Number(quality) > 0;
}

function eventStreamOnly(accept: string | undefined) {
  if (!accept || accept.includes(",")) return false;
  const [media, ...parameters] = accept.toLowerCase().split(";");
  return media?.trim() === "text/event-stream" && parameters.every(positiveQuality);
}

function headerSize(request: IncomingMessage, headers: OutgoingHttpHeaders) {
  let size = request.url?.length ?? 0;
  if (!headers.connection) size += "Connection".length + "keep-alive".length;
  if (
    !headers["content-length"] &&
    !headers["transfer-encoding"] &&
    !/^(?:GET|HEAD|DELETE|OPTIONS|TRACE|CONNECT)$/u.test(request.method ?? "GET")
  )
    size += "Content-Length".length + 1;
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const field of value) size += key.length + field.length;
    } else size += key.length + String(value).length;
  }
  return size;
}

function gameHeaders(
  request: IncomingMessage,
  origin: URL,
  upgrade: boolean,
  ip: string | undefined,
  passthrough: boolean,
  studio: ProductionSite["studio"],
) {
  const headers = endToEnd(request);
  for (const key of Object.keys(headers)) if (proxyHeader(key)) delete headers[key];
  headers.host = origin.host;
  headers["x-forwarded-host"] = origin.host;
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-port"] = origin.port || "443";
  if (ip) {
    headers["x-forwarded-for"] = ip;
    headers["x-real-ip"] = ip;
  }
  if (studio) {
    for (const key of Object.keys(headers))
      if (
        key.startsWith("x-od-studio-") ||
        key.startsWith("x-original-") ||
        key.startsWith("x-od-canary-")
      )
        delete headers[key];
    headers["x-od-public-origin"] = studio.publicOrigin;
  } else {
    const cookies = request.headers.cookie?.split(";").filter((pair) => !motionCookie(pair));
    if (cookies?.length && headers.cookie) headers.cookie = cookies.join(";").trimStart();
    else delete headers.cookie;
  }
  if (upgrade) {
    delete headers["content-length"];
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
  } else if (request.headers["transfer-encoding"]) headers["transfer-encoding"] = "chunked";
  if (!passthrough) return headers;
  const stream = !upgrade && eventStreamOnly(request.headers.accept);
  if (stream) headers["accept-encoding"] = "identity";
  if (!studio && headerSize(request, headers) >= maxHeaderSize) {
    delete headers["x-forwarded-host"];
    delete headers["x-forwarded-port"];
    delete headers["x-real-ip"];
    if (stream && headerSize(request, headers) >= maxHeaderSize) {
      // An empty Accept-Encoding also requests no content coding (RFC 9110 section 12.5.3).
      headers["accept-encoding"] = "";
      if (headerSize(request, headers) >= maxHeaderSize) delete headers["accept-encoding"];
    }
  }
  return headers;
}

function documentNavigation(
  { method, headers, url }: IncomingMessage,
  origin: URL,
  studio: boolean,
) {
  if (
    (method !== "GET" && method !== "HEAD") ||
    headers["sec-fetch-dest"] !== "document" ||
    headers["sec-fetch-mode"] !== "navigate" ||
    !acceptsHtml(headers.accept) ||
    headers.accept?.toLowerCase().includes("text/event-stream") ||
    headers.range !== undefined ||
    headers["transfer-encoding"] !== undefined ||
    (headers["content-length"] ?? "0") !== "0"
  )
    return false;
  // Firefox sends document navigation headers even for <a download> exports.
  const target = url && URL.parse(url, origin);
  if (!target || target.origin !== origin.origin) return false;
  const path = studio ? decodeURIComponent(target.pathname) : target.pathname;
  // An auth callback can consume a single-use code even when the upstream disconnects.
  if (studio && /^\/studio\/auth(?:[/?#]|$)/iu.test(path)) return false;
  return (
    !/\/(?:(?:[\w-]+-)?api|exports?|downloads?)(?:\/|$)|\.zip$/iu.test(path) &&
    !target.searchParams.has("download") &&
    !target.searchParams.has("raw")
  );
}

function tunnel(
  client: Socket,
  head: Buffer,
  peer: Duplex,
  reply: IncomingMessage,
  data: Buffer,
  isolate: boolean,
  requestId: string,
  studio: ProductionSite["studio"],
  api: boolean,
) {
  peer.on("error", () => client.destroy());
  if (client.destroyed || !client.writable) {
    peer.destroy();
    return;
  }
  client.once("close", () => peer.destroy());
  peer.once("close", () => client.destroy());
  const headers = endToEnd(reply, isolate);
  if (api) restrictCaching(headers);
  else studio?.responseHeaders(reply, headers);
  headers["x-od-request-id"] = requestId;
  const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
  for (const [key, values] of Object.entries(headers))
    for (const value of [values].flat()) lines.push(key + ": " + value);
  client.write(lines.join("\r\n") + "\r\n\r\n", "latin1");
  client.write(data);
  peer.write(head);
  client.pipe(peer).pipe(client);
}

function pipeGameResponse(
  incoming: IncomingMessage,
  response: ServerResponse,
  isolate: boolean,
  passthrough: boolean,
  studio: ProductionSite["studio"],
  api: boolean,
  digest?: string,
) {
  const status = incoming.statusCode ?? 502;
  const headers = endToEnd(incoming, isolate);
  if (api) restrictCaching(headers);
  else studio?.responseHeaders(incoming, headers, response.req);
  if (
    passthrough &&
    /^text\/event-stream(?:\s*;|$)/iu.test(incoming.headers["content-type"] ?? "")
  ) {
    headers["x-accel-buffering"] = "no";
    const control = studio || api ? "no-store" : incoming.headers["cache-control"];
    if (!control?.split(",").some((value) => value.trim().toLowerCase() === "no-transform"))
      headers["cache-control"] = control ? control + ", no-transform" : "no-transform";
  }
  if (digest && sendDesktopPage(incoming, response, headers, digest)) return;
  response.writeHead(status, headers);
  response.flushHeaders();
  incoming.pipe(response);
}

export function productionListener(
  site: ProductionSite,
  draining: () => boolean,
  metrics?: GatewayMetrics,
) {
  const mount = siteMount(site);
  return gameFullSite(
    { upstream: new URL(mount.gameService), mount, production: site },
    draining,
    metrics,
  );
}

export function overlayProbe(request: IncomingMessage) {
  return (
    request.method === "GET" &&
    (request.url === "/motion/_shell/readyz" || request.url === "/motion/_shell/healthz")
  );
}

type Routing = Site | { upstream: URL; mount: Site["mount"]; production: ProductionSite };
export function gameFullSite(config: Routing, draining: () => boolean, metrics?: GatewayMetrics) {
  const { mount } = config;
  const production = "production" in config ? config.production : undefined;
  const passthrough = !!production && passthroughOnly(production);
  const studio = production?.studio;
  const isolate = !studio && (!!production || !!mount.testOverlay);
  function destinationFor(request: IncomingMessage, upgrade: boolean) {
    if (mount.testOverlay) {
      if (!upgrade && overlayProbe(request)) return "shell";
      if (request.headersDistinct.host?.length !== 1 || request.headers.host !== origin.host)
        return "invalid";
    }
    return production
      ? productionRoute(request, production, upgrade)
      : gameFullSiteRoute(request.url ?? "", mount);
  }
  const origin = new URL(studio?.origin ?? mount.exitOrigin);
  const game = upstreamTransport(config.upstream);
  const upstreams = production?.upstreams;
  const services = {
    design: upstreams?.design && upstreamTransport(upstreams.design),
    opentv: upstreams?.opentv && upstreamTransport(upstreams.opentv),
  };
  const sockets = new Set<Socket>();
  let forced = false;
  const rejected = siteRejectionLogger();
  let unknownIpTotal = 0;

  function clientFor(request: IncomingMessage) {
    return "production" in config
      ? resolveClient(
          request,
          config.production.trusted,
          studio ? "studio" : passthrough ? "passthrough" : "strict",
        )
      : siteClient(request, config.trusted);
  }

  function egress(request: IncomingMessage) {
    return passthrough ? (clientFor(request).cloudflareClient ?? null) : undefined;
  }

  function forward(request: IncomingMessage, response: ServerResponse, head?: Buffer) {
    const resolved = clientFor(request);
    const log = beginSiteRequest(
      request,
      response,
      passthrough ? (resolved.cloudflareClient ?? null) : undefined,
    );
    response.setHeader("X-OD-Request-Id", log.requestId);
    const client = request.socket;
    let ip = resolved.ip ?? (!production && !mount.testOverlay ? "0.0.0.0" : undefined);
    if (studio) {
      response.setHeader("Cache-Control", "no-store");
      const signed = resolved.verifiedStudioChain ? studio.verify(request) : undefined;
      const visitor = canonicalIp(signed);
      if (!visitor || visitor === "0.0.0.0" || visitor === "::") {
        if (!resolved.verifiedStudioChain) rejected(403, log.requestId, resolved);
        else {
          const supplied = request.headers["x-od-studio-client-ip"];
          const kind = hopClass(typeof supplied === "string" ? supplied : undefined);
          const missing = request.headers["x-od-studio-signature"] === undefined;
          const invalid = signed !== undefined || ["missing", "empty", "malformed"].includes(kind);
          rejected(403, log.requestId, {
            reason: missing ? "missing_signature" : invalid ? "invalid_client" : "invalid_proof",
            hop: "client",
            hop_class: kind,
          });
        }
        response.once("finish", () => log.record(403));
        response.writeHead(403).end();
        return;
      }
      if (visitor !== resolved.observedIp || visitor !== resolved.reportedIp)
        console.warn(
          JSON.stringify({
            event: "studio_client_ip_mismatch",
            xff_matches: visitor === resolved.observedIp,
            cf_matches: visitor === resolved.reportedIp,
            ...(log.detailed && { request_id: log.requestId }),
          }),
        );
      ip = visitor;
    }
    if (studio ? inRange(ip, cloudflare) : resolved.cloudflareClient)
      console.log(
        JSON.stringify({
          event: "game_cloudflare_client_ip",
          hop_class: hopClass(ip),
          ...(log.detailed && { request_id: log.requestId }),
        }),
      );
    if (!ip || ip === "0.0.0.0" || resolved.edgeFallback) {
      unknownIpTotal++;
      if (!ip) {
        rejected(400, log.requestId, resolved);
        response.once("finish", () => log.record(400));
        response.writeHead(400).end();
        return;
      }
      console.warn(
        JSON.stringify({
          event: "game_unknown_client_ip",
          total: unknownIpTotal,
          reason: resolved.reason,
          hop: resolved.hop,
          hop_class: resolved.hop_class,
          cf_report: resolved.cf_report,
          ...(resolved.edgeFallback && { forwarded: "edge" }),
          ...(log.detailed && { request_id: log.requestId }),
        }),
      );
    }
    const route =
      upstreams || studio?.deployment === "test"
        ? serviceRoute(request.url ?? "", !!studio)
        : undefined;
    if (route === "forbidden") {
      response.once("finish", () => log.record(403));
      response.writeHead(403, { "Cache-Control": "no-store" }).end();
      return;
    }
    const service = route && services[route.product];
    const { upstream, send, secure, servername, agent } = service ?? game;
    const product = service && route.product;
    const streaming = passthrough || !!service;
    const navigation = !service && !head && documentNavigation(request, origin, !!studio);
    const headers = gameHeaders(request, origin, !!head, ip, streaming, studio);
    const digest =
      navigation && production?.desktop ? desktopTemplate(request, production.desktop) : undefined;
    if (production?.desktop) delete headers[privilegeHeader];
    if (digest) headers["accept-encoding"] = "identity";
    if (service) {
      response.setHeader("Cache-Control", "no-store");
      headers["x-od-request-id"] = log.requestId;
    }
    const options = {
      path: service ? route.path : request.url,
      method: request.method,
      headers,
      ...(secure && { servername }),
    };
    let reply: IncomingMessage | null = null;
    let observation = new GameForwardObservation();
    noteGameForward(response, null, observation, product);
    function record() {
      log.record(
        response.headersSent ? response.statusCode : (reply?.statusCode ?? null),
        reply,
        observation,
        product,
      );
    }
    let closed = false;
    let failed = false;
    function downstreamClosed() {
      observation.fail(forced ? "drain_timeout" : "downstream_closed");
    }
    function cleanup() {
      if (closed) return;
      closed = true;
      if (!response.writableFinished) downstreamClosed();
      if (!reply?.complete || !outbound.writableFinished) outbound.destroy();
      if (!reply?.complete) reply?.destroy();
      record();
    }
    function upstreamError() {
      if (client.destroyed || response.destroyed) downstreamClosed();
      else observation.fail("upstream_error");
    }
    function fail(timedOut = false) {
      upstreamError();
      if (closed || failed || response.destroyed || response.writableEnded) return;
      failed = true;
      if (response.headersSent) response.destroy();
      else if (timedOut) response.writeHead(504).end("Gateway Timeout");
      else response.writeHead(502).end("Bad Gateway");
    }

    function startAttempt(retry: boolean) {
      const attempt = send(upstream, {
        ...options,
        agent: head || retry ? false : agent,
        // Otherwise Node applies the free socket timeout during DNS and TCP setup.
        ...(!head && !navigation && { timeout: connectMs }),
      });
      const progress = observation;
      const canReplay = () => navigation && !retry && attempt.reusedSocket && !reply;
      function interrupted(reason: "connect_timeout" | "reset") {
        if (attempt !== outbound || closed || failed || reply) return;
        attempt.destroy();
        if (client.destroyed || response.destroyed || !client.writable || forced) return;
        progress.fail("upstream_error");
        const retrying = reason === "reset" && canReplay();
        if (navigation)
          console.warn(
            JSON.stringify({
              event: "game_document_interrupted",
              ...(log.detailed && { request_id: log.requestId }),
              reason,
              retrying,
              ...progress.fields(log.detailed),
            }),
          );
        if (!retrying) {
          fail(navigation && reason === "connect_timeout");
          return;
        }
        metrics?.gameDocumentRetry(performance.now() - log.started);
        observation = new GameForwardObservation(observation);
        noteGameForward(response, null, observation, product);
        outbound = startAttempt(true);
        outbound.end();
      }
      const deadline = setTimeout(
        () => interrupted("connect_timeout"),
        navigation ? 2_000 : connectMs,
      );
      attempt.once("finish", () => {
        progress.finishUpload();
        if (!metrics || !navigation || reply || attempt.destroyed) return;
        const waiting = setTimeout(() => {
          if (attempt === outbound && !attempt.destroyed && !reply && !closed && !failed)
            metrics.slowGameDocument(attempt.reusedSocket);
        }, 5_000);
        const cancel = () => clearTimeout(waiting);
        attempt.once("response", cancel);
        attempt.once("close", cancel);
      });
      attempt.once("socket", (socket) => {
        progress.assigned(attempt.reusedSocket);
        const connected = () => {
          clearTimeout(deadline);
          if (attempt.destroyed || reply) return;
          progress.connect();
        };
        if (socket.connecting) socket.once(secure ? "secureConnect" : "connect", connected);
        else connected();
      });
      attempt.once("close", () => {
        clearTimeout(deadline);
        if (canReplay()) interrupted("reset");
      });
      attempt.setTimeout(idleMs, () => attempt.destroy(new Error("Game idle timeout")));
      attempt.on("error", (error: NodeJS.ErrnoException) => {
        if (attempt !== outbound) return;
        if (
          canReplay() &&
          (error.code === "ECONNRESET" ||
            error.code === "EPIPE" ||
            error.code === "ERR_SOCKET_CLOSED")
        )
          interrupted("reset");
        else fail();
      });
      attempt.once("response", (incoming) => {
        clearTimeout(deadline);
        if (attempt !== outbound) incoming.destroy();
        else receive(incoming);
      });
      return attempt;
    }
    let outbound = startAttempt(false);
    request.on("error", () => {
      downstreamClosed();
      outbound.destroy();
    });
    response.on("error", () => response.destroy());
    response.once("close", cleanup);
    function receive(incoming: IncomingMessage) {
      incoming.on("error", () => {
        upstreamError();
        response.destroy();
      });
      if (closed || failed || client.destroyed || !client.writable) {
        incoming.destroy();
        return;
      }
      reply = incoming;
      observation.headers();
      noteGameForward(response, reply, observation, product);
      response.sendDate = false;
      if (production?.desktop) delete incoming.headersDistinct[privilegeHeader];
      pipeGameResponse(incoming, response, isolate, streaming, studio, !!service, digest);
    }
    if (head) {
      const disconnect = () => client.destroy();
      client.once("end", disconnect);
      client.once("close", cleanup);
      outbound.once("upgrade", (incoming, peer, data) => {
        if (closed || failed || client.destroyed || !client.writable) {
          peer.destroy();
          return;
        }
        client.off("end", disconnect);
        client.off("close", cleanup);
        response.off("close", cleanup);
        reply = incoming;
        observation.headers();
        response.detachSocket(client);
        record();
        if (production?.desktop) delete incoming.headersDistinct[privilegeHeader];
        tunnel(client, head, peer, incoming, data, isolate, log.requestId, studio, !!service);
      });
      outbound.end();
    } else if (navigation) {
      request.resume();
      outbound.end();
    } else {
      if (streaming && (request.headers["content-length"] || request.headers["transfer-encoding"]))
        outbound.flushHeaders();
      request.pipe(outbound);
    }
  }

  return {
    handle(request: IncomingMessage, response: ServerResponse) {
      const destination = destinationFor(request, false);
      function reject(status: number) {
        identifySiteError(request, response, egress(request));
        if (studio) response.setHeader("Cache-Control", "no-store");
        if (status === 503) response.setHeader("Connection", "close");
        response.writeHead(status).end();
      }
      if (destination === "too-long") reject(414);
      else if (destination === "invalid") reject(400);
      else if (
        destination !== "upstream" &&
        !(
          destination === "studio" &&
          gameStudioPath(request.url?.split("?", 1)[0] ?? "") &&
          (request.method !== "GET" || !acceptsHtml(request.headers.accept))
        )
      )
        return false;
      else if (production && !production.forward) reject(404);
      else if (draining()) reject(503);
      else forward(request, response);
      return true;
    },
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const client = request.socket;
      client.on("error", () => client.destroy());
      const destination = destinationFor(request, true);
      if (destination === "too-long") {
        socket.end(rawSiteError(414, request, egress(request)));
        return;
      }
      if (draining()) {
        socket.end(rawSiteError(503, request, egress(request)));
        return;
      }
      if (
        (production && !production.forward) ||
        request.method !== "GET" ||
        (request.headers["content-length"] !== undefined &&
          !(passthrough && request.headers["content-length"] === "0")) ||
        request.headers["transfer-encoding"] !== undefined ||
        (destination !== "upstream" &&
          !(destination === "studio" && gameStudioPath(request.url?.split("?", 1)[0] ?? ""))) ||
        request.headers.upgrade?.toLowerCase() !== "websocket"
      ) {
        socket.end(rawSiteError(400, request, egress(request)));
        return;
      }
      sockets.add(client);
      client.once("close", () => sockets.delete(client));
      client.setTimeout(idleMs, () => client.destroy());
      const response = new ServerResponse(request);
      response.shouldKeepAlive = false;
      response.assignSocket(client);
      response.once("finish", () => client.end());
      forward(request, response, head);
    },
    close() {
      forced = true;
      game.agent.destroy();
      for (const service of Object.values(services)) service?.agent.destroy();
      for (const client of sockets) client.destroy();
    },
  };
}
