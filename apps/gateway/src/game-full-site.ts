import { siteMount, productionRoute, type ProductionSite } from "./production-route.ts";
import { studioRoot, within } from "../../../registry/studio.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import {
  Agent as HttpAgent,
  request as httpRequest,
  ServerResponse,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP, SocketAddress, type BlockList, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { allowSameSite, type readGameFullSite } from "./env.ts";
import { sameSiteResponseHeaders } from "./studio-passthrough.ts";
import { acceptsHtml } from "./shell.ts";
import { gameStudioPath } from "../../../registry/ogsd-game.ts";
import { gameFullSiteRoute } from "./game-full-site-route.ts";
import { GameForwardObservation } from "./game-forward-observation.ts";
import { noteGameForward } from "./request-observation.ts";

type Site = NonNullable<ReturnType<typeof readGameFullSite>>;
const idleMs = 3_600_000;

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

function verifiedChain(request: IncomingMessage, trusted: ProductionSite["trusted"]) {
  const forwarded = request.headers["x-forwarded-for"];
  if (!trusted.length || typeof forwarded !== "string") return;
  const chain = forwarded.split(",").map((value) => value.trim());
  let hop = request.socket.remoteAddress;
  for (const ranges of trusted) {
    if (!inRange(hop, ranges)) return;
    hop = chain.pop();
  }
  return { visitor: canonicalIp(hop) };
}

export function productionIp(
  request: IncomingMessage,
  trusted: ProductionSite["trusted"],
  studioTarget?: ProductionSite["testTarget"],
  requireWorker = false,
) {
  const ip = verifiedChain(request, trusted)?.visitor;
  if (!ip || ip === "0.0.0.0" || ip === "::") return;
  const reported = request.headers["cf-connecting-ip"];
  // Cloudflare replaces the visitor IP on cross-zone Worker fetches with a shared address.
  if (
    studioTarget === "sm" &&
    trusted.length === 3 &&
    ip === "2a06:98c0:3600::103" &&
    reported === ip &&
    request.headers["x-od-studio-hop"] === "1" &&
    trusted[2]?.check(ip, "ipv6")
  )
    return ip;
  if (requireWorker || trusted.some((ranges) => inRange(ip, ranges))) return;
  if (
    reported !== undefined &&
    (typeof reported !== "string" || canonicalIp(reported.trim()) !== ip)
  )
    return;
  return ip;
}

export function studioIp(
  request: IncomingMessage,
  studio: NonNullable<ProductionSite["studio"]>,
  origin: URL,
  site: ProductionSite,
) {
  const headers = request.headers;
  if (
    headers.host !== studio.host ||
    headers["x-forwarded-host"] !== origin.host ||
    headers["x-forwarded-proto"] !== "https" ||
    headers["x-original-uri"] !== request.url ||
    headers.forwarded !== undefined ||
    [
      "host",
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-original-uri",
      "origin",
      "cookie",
      "sec-fetch-site",
    ].some((key) => (request.headersDistinct[key]?.length ?? 0) > 1)
  )
    return;
  const sameSite = allowSameSite && site.sameSiteRouter;
  if (sameSite && origin.origin === sameSite.origin.origin) {
    if (
      studio.trusted.length !== 3 ||
      headers["x-od-studio-hop"] !== "1" ||
      !within(request.url!.split("?", 1)[0]!, studioRoot)
    )
      return;
    const chain = verifiedChain(request, studio.trusted);
    if (!chain) return;
    const visitor = canonicalIp(sameSite.verify(request, origin.origin, studio.host));
    if (!visitor || visitor === "0.0.0.0" || visitor === "::") return;
    const reported = headers["cf-connecting-ip"];
    const cf = typeof reported === "string" ? canonicalIp(reported.trim()) : undefined;
    if (visitor !== chain.visitor || visitor !== cf)
      console.warn(
        JSON.stringify({
          event: "studio_client_ip_mismatch",
          xff_matches: visitor === chain.visitor,
          cf_matches: visitor === cf,
        }),
      );
    return visitor;
  }
  if (
    headers["x-forwarded-for"]?.toString().split(",").length !== studio.trusted.length ||
    ["x-forwarded-for", "cf-connecting-ip"].some(
      (key) => (request.headersDistinct[key]?.length ?? 0) > 1,
    )
  )
    return;
  const ip = productionIp(
    request,
    studio.trusted,
    site.test ? site.testTarget : undefined,
    !!site.studioPassthrough,
  );
  if (!ip || !site.studioPassthrough) return ip;
  return site.studioPassthrough(request, origin.origin, studio.host);
}

export function clientIp(request: IncomingMessage, trusted: Site["trusted"]) {
  if (!trusted.ingress) return productionIp(request, [trusted.alb, trusted.cloudflare]);
  if (!inRange(request.socket.remoteAddress, trusted.ingress)) return;
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded !== "string") return;
  const chain = forwarded.split(",");
  if (
    !inRange(chain.at(-1)?.trim(), trusted.alb) ||
    !inRange(chain.at(-2)?.trim(), trusted.cloudflare)
  )
    return;
  const client = canonicalIp(chain.at(-3)?.trim());
  const reported = request.headers["cf-connecting-ip"];
  if (
    reported !== undefined &&
    (typeof reported !== "string" || canonicalIp(reported.trim()) !== client)
  )
    return;
  return client;
}

const proxyHeaders = new Set([
  "forwarded",
  "expect",
  "cf-connecting-ip",
  "cf-connecting-ipv6",
  "cf-pseudo-ipv4",
  "true-client-ip",
  "x-od-public-origin",
  "x-original-host",
  "x-host",
  "x-client-ip",
  "x-original-forwarded-for",
  "x-cluster-client-ip",
  "x-proxyuser-ip",
  "x-original-url",
  "x-rewrite-url",
]);

export function proxyHeader(key: string) {
  return key.startsWith("x-forwarded-") || proxyHeaders.has(key);
}

function gameHeaders(
  request: IncomingMessage,
  origin: URL,
  upgrade: boolean,
  ip: string,
  studioHost: string | undefined,
) {
  const headers = endToEnd(request);
  for (const key of Object.keys(headers)) if (proxyHeader(key)) delete headers[key];
  headers.host = studioHost ?? origin.host;
  headers["x-forwarded-host"] = headers.host;
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-port"] = origin.port || "443";
  headers["x-forwarded-for"] = ip;
  headers["x-real-ip"] = ip;
  if (studioHost) {
    delete headers["x-od-studio-hop"];
    delete headers["x-od-studio-signature"];
    delete headers["x-od-studio-client-ip"];
    delete headers["x-original-uri"];
    headers["x-od-public-origin"] = origin.origin;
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
  return headers;
}

function documentNavigation({ method, headers, url }: IncomingMessage, origin: URL) {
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
  return (
    !!target &&
    target.origin === origin.origin &&
    !/\/(?:(?:[\w-]+-)?api|exports?|downloads?)(?:\/|$)|\.zip$/iu.test(target.pathname) &&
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
  sameZone: boolean,
) {
  peer.on("error", () => client.destroy());
  if (client.destroyed || !client.writable) {
    peer.destroy();
    return;
  }
  client.once("close", () => peer.destroy());
  peer.once("close", () => client.destroy());
  const headers = endToEnd(reply, isolate);
  if (sameZone) sameSiteResponseHeaders(reply, headers);
  const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
  for (const [key, values] of Object.entries(headers))
    for (const value of [values].flat()) lines.push(key + ": " + value);
  client.write(lines.join("\r\n") + "\r\n\r\n", "latin1");
  client.write(data);
  peer.write(head);
  client.pipe(peer).pipe(client);
}

export function productionListener(site: ProductionSite, draining: () => boolean) {
  const mount = siteMount(site);
  return gameFullSite({ upstream: new URL(mount.gameService), mount, production: site }, draining);
}

export function overlayProbe(request: IncomingMessage) {
  return (
    request.method === "GET" &&
    (request.url === "/motion/_shell/readyz" || request.url === "/motion/_shell/healthz")
  );
}

type Routing = Site | { upstream: URL; mount: Site["mount"]; production: ProductionSite };
export function gameFullSite(config: Routing, draining: () => boolean) {
  const { upstream, mount } = config;
  const production = "production" in config ? config.production : undefined;
  const studio = production?.studioPassthrough && production.studio;
  const isolate = !studio && (!!production || !!mount.testOverlay);
  function destinationFor(request: IncomingMessage, upgrade: boolean) {
    if (mount.testOverlay) {
      if (!upgrade && overlayProbe(request)) return "shell";
      if (request.headersDistinct.host?.length !== 1 || request.headers.host !== defaultOrigin.host)
        return "invalid";
    }
    return production
      ? productionRoute(request, production, upgrade)
      : gameFullSiteRoute(request.url ?? "", mount);
  }
  const defaultOrigin = new URL(studio ? studio.publicOrigin : mount.exitOrigin);
  const secure = upstream.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;
  // Retire free sockets before Game's five-second cutoff even without a Keep-Alive hint.
  const agent = new (secure ? HttpsAgent : HttpAgent)({ keepAlive: true, timeout: 3_000 });
  const hostname = upstream.hostname.replace(/^\[|\]$/gu, "");
  const sockets = new Set<Socket>();
  let forced = false;
  let unknownIpTotal = 0;

  function sameZoneRequest(request: IncomingMessage) {
    const router = allowSameSite && studio && production.sameSiteRouter;
    return router && request.headers["x-forwarded-host"] === router.origin.host
      ? router.origin
      : undefined;
  }

  function forward(request: IncomingMessage, response: ServerResponse, head?: Buffer) {
    const started = performance.now();
    const startedAt = Date.now();
    const client = request.socket;
    const sameZone = sameZoneRequest(request);
    const origin = sameZone ?? defaultOrigin;
    if (head && sameZone) response.setHeader("Cache-Control", "no-store");
    const ip = studio
      ? studioIp(request, studio, origin, production)
      : "production" in config
        ? productionIp(request, config.production.trusted)
        : (clientIp(request, config.trusted) ?? (mount.testOverlay ? undefined : "0.0.0.0"));
    if (!ip || ip === "0.0.0.0") {
      unknownIpTotal++;
      console.warn(JSON.stringify({ event: "game_unknown_client_ip", total: unknownIpTotal }));
    }
    if (!ip) {
      response.writeHead(studio ? 403 : 400).end();
      return;
    }
    // OpenGame matches decoded path segments, and auth may redeem a code before sending headers.
    const auth = studio && within(decodeURI(request.url!.split("?", 1)[0]!), studioRoot + "/auth");
    const navigation = !head && !auth && documentNavigation(request, origin);
    const options = {
      path: request.url,
      method: request.method,
      headers: gameHeaders(request, origin, !!head, ip, studio ? studio.host : undefined),
      ...(secure && { servername: isIP(hostname) ? "" : hostname }),
    };
    let reply: IncomingMessage | null = null;
    let observation = new GameForwardObservation();
    const observed = noteGameForward(response, null, observation);
    function record() {
      if (observed) return;
      console.log(
        JSON.stringify({
          event: "game_forward",
          backend: GAME_PRODUCT,
          upstream_status: reply?.statusCode ?? null,
          duration_ms: performance.now() - started,
          request_started_at: new Date(startedAt).toISOString(),
          timestamp: new Date().toISOString(),
          ...observation.fields(),
        }),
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
      const attempt = send(upstream, { ...options, agent: head || retry ? false : agent });
      const progress = observation;
      function interrupted(reason: "connect_timeout" | "headers_timeout" | "reset") {
        if (attempt !== outbound || closed || failed || reply) return;
        attempt.destroy();
        if (client.destroyed || response.destroyed || !client.writable || forced) return;
        progress.fail("upstream_error");
        const retrying = navigation && !retry;
        if (navigation)
          console.warn(
            JSON.stringify({
              event: "game_document_interrupted",
              reason,
              retrying,
              ...progress.fields(),
            }),
          );
        if (!retrying) {
          fail(navigation && reason !== "reset");
          return;
        }
        observation = new GameForwardObservation();
        noteGameForward(response, null, observation);
        outbound = startAttempt(true);
        outbound.end();
      }
      let deadline = setTimeout(() => interrupted("connect_timeout"), navigation ? 2_000 : 10_000);
      attempt.once("finish", () => progress.finishUpload());
      attempt.once("socket", (socket) => {
        progress.assigned(attempt.reusedSocket);
        const connected = () => {
          clearTimeout(deadline);
          if (attempt.destroyed || reply) return;
          progress.connect();
          if (navigation) deadline = setTimeout(() => interrupted("headers_timeout"), 5_000);
        };
        if (socket.connecting) socket.once(secure ? "secureConnect" : "connect", connected);
        else connected();
      });
      attempt.once("close", () => clearTimeout(deadline));
      attempt.setTimeout(idleMs, () => attempt.destroy(new Error("Game idle timeout")));
      attempt.on("error", (error: NodeJS.ErrnoException) => {
        if (attempt !== outbound) return;
        if (navigation && attempt.reusedSocket && !reply && error.code === "ECONNRESET")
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
      noteGameForward(response, reply, observation);
      response.sendDate = false;
      const headers = endToEnd(incoming, isolate);
      if (sameZone) sameSiteResponseHeaders(incoming, headers, request);
      response.writeHead(incoming.statusCode ?? 502, headers);
      response.flushHeaders();
      incoming.pipe(response);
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
        tunnel(client, head, peer, incoming, data, isolate, !!sameZone);
      });
      outbound.end();
    } else if (navigation) {
      request.resume();
      outbound.end();
    } else request.pipe(outbound);
  }

  return {
    handle(request: IncomingMessage, response: ServerResponse) {
      if (!studio && production?.studio && request.headers.host === production.studio.host)
        return false;
      const destination = destinationFor(request, false);
      if (sameZoneRequest(request)) response.setHeader("Cache-Control", "no-store");
      if (destination === "too-long") response.writeHead(414).end();
      else if (destination === "invalid") response.writeHead(400).end();
      else if (
        destination !== "upstream" &&
        !(
          destination === "studio" &&
          gameStudioPath(request.url?.split("?", 1)[0] ?? "") &&
          (request.method !== "GET" || !acceptsHtml(request.headers.accept))
        )
      )
        return false;
      else if (production && !production.forward) response.writeHead(404).end();
      else if (draining()) response.writeHead(503, { Connection: "close" }).end();
      else forward(request, response);
      return true;
    },
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const client = request.socket;
      client.on("error", () => client.destroy());
      const destination = destinationFor(request, true);
      if (destination === "too-long") {
        socket.end("HTTP/1.1 414 URI Too Long\r\nConnection: close\r\n\r\n");
        return;
      }
      if (draining()) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      if (
        (production && !production.forward) ||
        request.method !== "GET" ||
        request.headers["content-length"] !== undefined ||
        request.headers["transfer-encoding"] !== undefined ||
        (destination !== "upstream" &&
          !(destination === "studio" && gameStudioPath(request.url?.split("?", 1)[0] ?? ""))) ||
        request.headers.upgrade?.toLowerCase() !== "websocket"
      ) {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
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
      agent.destroy();
      for (const client of sockets) client.destroy();
    },
  };
}
