import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import {
  request as httpRequest,
  ServerResponse,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, SocketAddress, type BlockList, type Socket } from "node:net";
import { posix } from "node:path";
import type { Duplex } from "node:stream";
import type { readGameFullSite } from "./env.ts";
import { motionServicePath, type MotionMount } from "./motion-mount.ts";
import { noteGameForward } from "./request-observation.ts";

type Site = NonNullable<ReturnType<typeof readGameFullSite>>;
const idleMs = 3_600_000;

function owner(path: string, mount: MotionMount) {
  if (motionServicePath(path, mount)) return "service";
  if (path === mount.shellAssetPrefix || path.startsWith(mount.shellAssetPrefix + "/"))
    return "shell";
  if (path === mount.mountBase || path.startsWith(mount.mountBase + "/")) return "mount";
  return "upstream";
}

function route(target: string, mount: MotionMount) {
  if (!target.startsWith("/") || target.includes("#")) return "invalid";
  const raw = target.split("?", 1)[0] ?? "";
  const original = owner(raw, mount);
  let candidates = new Set([raw]);
  for (let depth = 0; depth < 5; depth++) {
    const next = new Set<string>();
    for (const path of candidates) {
      const slashes = path.replaceAll("\\", "/");
      const normalized = posix.normalize(slashes);
      if (original !== "upstream" && normalized !== path) return "invalid";
      const variants = new Set([path, normalized]);
      // URL parsers can remove encoded dot segments while separators are still encoded.
      const dots = slashes.replace(/%2e/giu, ".");
      if (dots !== slashes) variants.add(posix.normalize(dots));
      for (const variant of variants) {
        if (owner(variant.toLowerCase(), mount) !== original) return "invalid";
        const decoded = variant.replace(/%([\da-f]{2})/giu, (_, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        );
        if (decoded !== variant) next.add(decoded);
      }
    }
    if (!next.size) return original;
    candidates = next;
  }
  return "invalid";
}

function endToEnd(message: IncomingMessage) {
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
  return headers;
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

function clientIp(request: IncomingMessage, trusted: Site["trusted"]) {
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
  "x-original-host",
  "x-host",
  "x-client-ip",
  "x-original-forwarded-for",
  "x-cluster-client-ip",
  "x-proxyuser-ip",
  "x-original-url",
  "x-rewrite-url",
]);

function gameHeaders(request: IncomingMessage, origin: URL, upgrade: boolean, ip: string) {
  const headers = endToEnd(request);
  for (const key of Object.keys(headers))
    if (key.startsWith("x-forwarded-") || proxyHeaders.has(key)) delete headers[key];
  headers.host = origin.host;
  headers["x-forwarded-host"] = origin.host;
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-port"] = origin.port || "443";
  headers["x-forwarded-for"] = ip;
  headers["x-real-ip"] = ip;
  const cookies = request.headers.cookie
    ?.split(";")
    .filter((pair) => !/^(?:omm_|__Secure-od-motion-)/u.test(pair.trimStart()));
  if (cookies?.length && headers.cookie) headers.cookie = cookies.join(";").trimStart();
  else delete headers.cookie;
  if (upgrade) {
    delete headers["content-length"];
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
  } else if (request.headers["transfer-encoding"]) headers["transfer-encoding"] = "chunked";
  return headers;
}

function tunnel(client: Socket, head: Buffer, peer: Duplex, reply: IncomingMessage, data: Buffer) {
  peer.on("error", () => client.destroy());
  if (client.destroyed || !client.writable) {
    peer.destroy();
    return;
  }
  client.once("close", () => peer.destroy());
  peer.once("close", () => client.destroy());
  const headers = endToEnd(reply);
  const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
  for (const [key, values] of Object.entries(headers))
    for (const value of [values].flat()) lines.push(key + ": " + value);
  client.write(lines.join("\r\n") + "\r\n\r\n", "latin1");
  client.write(data);
  peer.write(head);
  client.pipe(peer).pipe(client);
}

export function gameFullSite({ upstream, mount, trusted }: Site, draining: () => boolean) {
  const origin = new URL(mount.exitOrigin);
  const secure = upstream.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;
  const hostname = upstream.hostname.replace(/^\[|\]$/gu, "");
  const sockets = new Set<Socket>();
  let unknownIpTotal = 0;

  function forward(request: IncomingMessage, response: ServerResponse, head?: Buffer) {
    const started = performance.now();
    const client = request.socket;
    const ip = clientIp(request, trusted) ?? "0.0.0.0";
    if (ip === "0.0.0.0") {
      unknownIpTotal++;
      console.warn(JSON.stringify({ event: "game_unknown_client_ip", total: unknownIpTotal }));
    }
    const outbound = send(upstream, {
      path: request.url,
      method: request.method,
      headers: gameHeaders(request, origin, !!head, ip),
      ...(head && { agent: false }),
      ...(secure && { servername: isIP(hostname) ? "" : hostname }),
    });
    let reply: IncomingMessage | null = null;
    const observed = noteGameForward(response, null);
    function record() {
      if (observed) return;
      console.log(
        JSON.stringify({
          event: "game_forward",
          backend: GAME_PRODUCT,
          upstream_status: reply?.statusCode ?? null,
          duration_ms: performance.now() - started,
        }),
      );
    }
    let closed = false;
    let failed = false;
    function cleanup() {
      if (closed) return;
      closed = true;
      if (!reply?.complete || !outbound.writableFinished) outbound.destroy();
      if (!reply?.complete) reply?.destroy();
      record();
    }
    function fail() {
      if (closed || failed || response.destroyed || response.writableEnded) return;
      failed = true;
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end("Bad Gateway");
    }
    const connectTimer = setTimeout(
      () => outbound.destroy(new Error("Game connect timeout")),
      10_000,
    );
    outbound.once("socket", (socket) => {
      if (socket.connecting)
        socket.once(secure ? "secureConnect" : "connect", () => clearTimeout(connectTimer));
      else clearTimeout(connectTimer);
    });
    outbound.once("close", () => clearTimeout(connectTimer));
    outbound.setTimeout(idleMs, () => outbound.destroy(new Error("Game idle timeout")));
    outbound.on("error", fail);
    request.on("error", () => outbound.destroy());
    response.on("error", () => response.destroy());
    response.once("close", cleanup);
    outbound.once("response", (incoming) => {
      incoming.on("error", () => response.destroy());
      if (closed || failed || client.destroyed || !client.writable) {
        incoming.destroy();
        return;
      }
      reply = incoming;
      noteGameForward(response, reply);
      response.sendDate = false;
      response.writeHead(incoming.statusCode ?? 502, endToEnd(incoming));
      response.flushHeaders();
      incoming.pipe(response);
    });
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
        response.detachSocket(client);
        record();
        tunnel(client, head, peer, incoming, data);
      });
      outbound.end();
    } else request.pipe(outbound);
  }

  return {
    idleMs,
    handle(request: IncomingMessage, response: ServerResponse) {
      const destination = route(request.url ?? "", mount);
      if (destination === "invalid") response.writeHead(400).end();
      else if (destination !== "upstream") return false;
      else if (draining()) response.writeHead(503, { Connection: "close" }).end();
      else forward(request, response);
      return true;
    },
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const client = request.socket;
      client.on("error", () => client.destroy());
      if (draining()) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      if (
        request.method !== "GET" ||
        request.headers["content-length"] !== undefined ||
        request.headers["transfer-encoding"] !== undefined ||
        route(request.url ?? "", mount) !== "upstream" ||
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
      for (const client of sockets) client.destroy();
    },
  };
}
