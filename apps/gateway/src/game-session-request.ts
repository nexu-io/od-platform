import type { IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";
import session from "../../../registry/game-session.json" with { type: "json" };
import { isRecord } from "../../../registry/motion-delivery.ts";
import { isDesignTestHost } from "./design-test.ts";
import { failure, jsonMedia } from "./game-session-response.ts";
import { sessionCookie, testHost } from "./game-session-motion.ts";

export const gameOrigin = "https://" + testHost;
const catalog = "/api/game/games";
const anonymous = new Set([
  "/api/game/healthz",
  catalog + "/external-feed",
  "/api/game/agent-runtimes",
]);
const reserved = new Set([
  "external-feed",
  "external-cover",
  "import",
  "random-trial",
  "interactions",
  "search",
  "community-feed",
  "community-follows",
  "market-trends",
  "trend-board",
]);
const operations = new Set([
  "GET",
  "GET/card",
  "GET/tuning",
  "POST/update-meta",
  "PUT/tuning/draft",
  "POST/tuning/commit",
]);
const paging = ["limit", "offset", "cursor", "locale", "category", "sort"];
const card = ["templatePublicationId", "details"];

function fields(method: string, path: string) {
  if (path === catalog) {
    if (method === "GET") return paging;
    if (method === "POST") return [];
  }
  const match = /^\/api\/game\/games\/([\w-]{1,128})(\/.+)?$/u.exec(path);
  if (!match?.[1] || reserved.has(match[1]) || !operations.has(method + (match[2] ?? ""))) return;
  return match[2] === "/card" ? card : [];
}

function validValue(name: string, value: string) {
  if (!value || /[\p{Cc}\\]/u.test(value)) return false;
  switch (name) {
    case "limit":
      return /^\d+$/u.test(value) && Number(value) > 0 && Number(value) <= 100;
    case "offset":
      return /^\d+$/u.test(value) && Number.isSafeInteger(Number(value));
    case "details":
      return value === "play";
    case "templatePublicationId":
      return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
    default:
      return value.trim().length > 0;
  }
}

function canonicalSearch(raw: string | undefined, names: string[]) {
  if (raw === undefined) return "";
  if (!raw || Buffer.byteLength(raw) > 2048 || raw.includes("?") || raw.split("&").includes(""))
    return;
  try {
    decodeURIComponent(raw);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return;
  }
  const query = new URLSearchParams(raw);
  const sorted = new URLSearchParams();
  for (const name of names) {
    const value = query.get(name);
    if (value === null) continue;
    if (!validValue(name, value)) return;
    sorted.set(name, value);
  }
  const search = sorted.toString();
  if (sorted.size === query.size && search.length <= 2048) return "?" + search;
}

const ingress = new BlockList();
for (const { network, prefix } of session.ingressSubnets) ingress.addSubnet(network, prefix);

export function trustedTransport(incoming: IncomingMessage, request: Request) {
  const peer = incoming.socket.remoteAddress;
  if (new URL(request.url).protocol === "https:")
    return "encrypted" in incoming.socket && incoming.socket.encrypted === true;
  if (!peer || incoming.headersDistinct["x-forwarded-proto"]?.[0] !== "https") return false;
  const family = isIP(peer);
  return family !== 0 && ingress.check(peer, family === 6 ? "ipv6" : "ipv4");
}

function browserHeaders(incoming: IncomingMessage, request: Request, write: boolean) {
  const h = incoming.headersDistinct;
  for (const name of [
    "host",
    "origin",
    "sec-fetch-site",
    "content-type",
    "content-encoding",
    "x-forwarded-proto",
    "cookie",
  ]) {
    if ((h[name]?.length ?? 0) > 1) return failure(400);
  }
  if (
    h.host?.[0] !== testHost ||
    !isDesignTestHost(request) ||
    !trustedTransport(incoming, request) ||
    (h["x-forwarded-proto"] && h["x-forwarded-proto"][0] !== "https") ||
    ((write || h.origin) && h.origin?.[0] !== gameOrigin)
  )
    return failure(403);
  if (
    h["content-encoding"] ||
    ((write || h["content-type"]) && !jsonMedia.test(h["content-type"]?.[0] ?? ""))
  )
    return failure(415);
}

export function admission(incoming: IncomingMessage | undefined, request: Request) {
  const raw = incoming?.url;
  const method = incoming?.method;
  if (
    !incoming ||
    !raw ||
    !method ||
    method !== request.method ||
    !incoming.headersDistinct ||
    /[^!-~]|[#\\]/u.test(raw)
  )
    return failure(400);
  const split = raw.indexOf("?");
  const path = split < 0 ? raw : raw.slice(0, split);
  if (
    path !== new URL(request.url).pathname ||
    !path.startsWith("/") ||
    /%|\.\.|\/\/|\/$/u.test(path)
  )
    return failure(400);
  if (!path.startsWith("/api/game/")) return failure(404);
  if (
    ["x-od-game-assertion", "x-http-method-override", "x-method-override", "x-http-method"].some(
      (name) => incoming.headersDistinct[name] !== undefined,
    )
  )
    return failure(400);
  if (method === "GET" && anonymous.has(path)) return { public: true } as const;
  const names = fields(method, path);
  if (!names) return failure(404);
  const write = method !== "GET";
  const error = browserHeaders(incoming, request, write);
  if (error) return error;
  const cookie = sessionCookie(incoming.headersDistinct.cookie);
  if (cookie instanceof Response) return cookie;
  if (!cookie && path === catalog && !write) return { public: true } as const;
  const site = incoming.headersDistinct["sec-fetch-site"];
  if (site && site[0] !== "same-origin") return failure(403);
  const query = canonicalSearch(split < 0 ? undefined : raw.slice(split + 1), names);
  if (query === undefined) return failure(400);
  if (!cookie) return failure(401);
  return {
    public: false,
    method,
    write,
    cookie,
    target: "/cloud-api" + path.slice("/api/game".length) + query,
  } as const;
}

function validBody(target: string, data: unknown) {
  if (
    !isRecord(data) ||
    ["userId", "workspaceId", "appUserId", "externalWorkspaceId", "role", "scopes", "_method"].some(
      (name) => Object.hasOwn(data, name),
    )
  )
    return false;
  if (target === "/cloud-api/games")
    return (
      typeof data.requestId === "string" &&
      /^[A-Za-z0-9][\w:.-]{0,199}$/u.test(data.requestId) &&
      typeof data.prompt === "string" &&
      !!data.prompt.trim() &&
      data.prompt.length <= 20000 &&
      (data.multiplayer === undefined || data.multiplayer === false)
    );
  if (target.endsWith("/update-meta")) {
    for (const [key, limit] of Object.entries({ title: 200, description: 20000, controls: 4000 })) {
      const value = data[key];
      if (
        value !== undefined &&
        (typeof value !== "string" || !value.trim() || value.length > limit)
      )
        return false;
    }
    return Object.keys(data).every((name) =>
      [
        "title",
        "description",
        "controls",
        "cover",
        "gameplayScreenshots",
        "i18n",
        "genre",
        "style",
        "setting",
        "orientation",
        "playableAd",
        "ads",
      ].includes(name),
    );
  }
  if (data.patch !== undefined && !isRecord(data.patch)) return false;
  if (target.endsWith("/tuning/commit"))
    return typeof data.expectedRevision === "string" && !!data.expectedRevision.trim();
  return true;
}

export async function gameBody(incoming: IncomingMessage, write: boolean, target: string) {
  const limit =
    target.endsWith("/tuning/commit") || target.endsWith("/tuning/draft") ? 65536 : 524288;
  let length = 0;
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
      if (!write || !Buffer.isBuffer(chunk)) return failure(400);
      length += chunk.length;
      if (length > limit) return failure(413);
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (
      write &&
      !validBody(
        target,
        JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)),
      )
    )
      return failure(400);
    return bytes;
  } catch {
    return failure(400);
  }
}
