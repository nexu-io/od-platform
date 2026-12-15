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
  let path = raw;
  for (let depth = 0; depth < 5; depth++) {
    const normalized = posix.normalize(path.replaceAll("\\", "/"));
    const canonical = owner(normalized.toLowerCase(), mount);
    if (canonical !== original || (original !== "upstream" && normalized !== path))
      return "invalid";
    const decoded = path.replace(/%([\da-f]{2})/giu, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (decoded === path) return original;
    path = decoded;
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
  if (isIP(ip) === 6) return new SocketAddress({ address: ip, family: "ipv6" }).address;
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

function gameHeaders(
  request: IncomingMessage,
  origin: URL,
  upgrade: boolean,
  trusted: Site["trusted"],
) {
  const headers = endToEnd(request);
  for (const key of Object.keys(headers))
    if (key.startsWith("x-forwarded-") || key === "forwarded" || key === "expect")
      delete headers[key];
  headers.host = origin.host;
  headers["x-forwarded-host"] = origin.host;
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-port"] = origin.port || "443";
  const ip = clientIp(request, trusted) ?? "0.0.0.0";
  delete headers["cf-connecting-ip"];
  delete headers["true-client-ip"];
  headers["x-forwarded-for"] = ip;
  headers["x-real-ip"] = ip;
  const cookies = request.headers.cookie
    ?.split(";")
    .filter((pair) => !/^(?:omm_|__Secure-od-motion-)/u.test(pair.trimStart()));
  if (cookies?.length && headers.cookie) headers.cookie = cookies.join(";").trimStart();
  else delete headers.cookie;
  if (upgrade) {
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
  } else if (request.headers["transfer-encoding"]) headers["transfer-encoding"] = "chunked";
  return headers;
}

function tunnel(client: Socket, head: Buffer, peer: Duplex, reply: IncomingMessage, data: Buffer) {
  const headers = endToEnd(reply);
  const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
  for (const [key, values] of Object.entries(headers))
    for (const value of [values].flat()) lines.push(key + ": " + value);
  client.write(lines.join("\r\n") + "\r\n\r\n", "latin1");
  client.write(data);
  peer.write(head);
  client.once("close", () => peer.destroy());
  peer.once("error", () => client.destroy());
  peer.once("close", () => client.destroy());
  client.pipe(peer).pipe(client);
}

export function gameFullSite({ upstream, mount, trusted }: Site, draining: () => boolean) {
  const origin = new URL(mount.exitOrigin);
  const secure = upstream.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;
  const hostname = upstream.hostname.replace(/^\[|\]$/gu, "");
  const sockets = new Set<Socket>();

  function forward(request: IncomingMessage, response: ServerResponse, head?: Buffer) {
    const started = performance.now();
    const client = request.socket;
    const outbound = send(upstream, {
      path: request.url,
      method: request.method,
      headers: gameHeaders(request, origin, !!head, trusted),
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
    function fail() {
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
    outbound.once("error", fail);
    request.once("error", () => outbound.destroy());
    response.once("close", () => {
      if (!reply?.complete || !outbound.writableFinished) outbound.destroy();
      if (!reply?.complete) reply?.destroy();
      record();
    });
    outbound.once("response", (incoming) => {
      reply = incoming;
      noteGameForward(response, reply);
      response.sendDate = false;
      response.writeHead(incoming.statusCode ?? 502, endToEnd(incoming));
      response.flushHeaders();
      incoming.once("error", () => response.destroy());
      incoming.pipe(response);
    });
    if (head) {
      outbound.once("upgrade", (incoming, peer, data) => {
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
      else if (draining()) response.writeHead(503).end();
      else forward(request, response);
      return true;
    },
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const client = request.socket;
      client.on("error", () => client.destroy());
      if (
        draining() ||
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
