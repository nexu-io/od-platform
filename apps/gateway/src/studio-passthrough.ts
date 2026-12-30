import { createHmac, createSecretKey, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import fixedTest from "../../../registry/fixed-test-site.json" with { type: "json" };
import services from "../../../registry/production-services.json" with { type: "json" };

const studioSettings = {
  prod: {
    sites: [
      { origin: "https://studio-origin.open-design.ai", publicOrigin: "https://open-design.ai" },
    ],
    gameService: services.service,
    signingKey: "OD_STUDIO_SAME_SITE_SIGNING_KEY",
  },
  test: {
    sites: fixedTest.studioSites,
    gameService: fixedTest.gameService,
    signingKey: "OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY",
  },
} as const;

function route(request: IncomingMessage, upgrade: boolean) {
  const raw = request.url ?? "";
  if (
    !upgrade &&
    request.method === "GET" &&
    !request.headers["x-forwarded-for"] &&
    (raw === "/readyz" || raw === "/healthz")
  )
    return "probe";
  const path = raw.split("?", 1)[0] ?? "";
  if (Buffer.byteLength(path) > 8192) return "too-long";
  if (raw.includes("#") || !(path === "/studio" || path.startsWith("/studio/"))) return "invalid";
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return "invalid";
  }
  if (
    decoded.includes("//") ||
    decoded.includes("\\") ||
    /%[\da-f]{2}/iu.test(decoded) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/u.test(decoded) ||
    /\p{Cc}/u.test(decoded)
  )
    return "invalid";
  return "upstream";
}

const assetTypes = new Map([
  ["js", ["text/javascript", "application/javascript"]],
  ["mjs", ["text/javascript", "application/javascript"]],
  ["cjs", ["application/octet-stream"]],
  ["css", ["text/css"]],
  ["wasm", ["application/wasm"]],
  ["woff", ["font/woff"]],
  ["woff2", ["font/woff2"]],
  ["ttf", ["font/ttf"]],
  ["otf", ["font/otf"]],
  ["svg", ["image/svg+xml"]],
  ["png", ["image/png"]],
  ["jpg", ["image/jpeg"]],
  ["jpeg", ["image/jpeg"]],
  ["webp", ["image/webp"]],
  ["avif", ["image/avif"]],
  ["gif", ["image/gif"]],
  ["ico", ["image/x-icon"]],
  ["mp4", ["video/mp4"]],
  ["webm", ["video/webm"]],
  ["m4a", ["audio/mp4"]],
]);

function immutableAsset(request: IncomingMessage, reply: IncomingMessage) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (![200, 206, 304].includes(reply.statusCode ?? 0) || reply.headers["set-cookie"]) return false;
  const path = request.url?.split("?", 1)[0] ?? "";
  if (path.includes("..")) return false;
  // Game copies unversioned epm-* media into editor-assets alongside Vite output; OpenTV emits fingerprinted Vite output under opentv-app/assets.
  const match =
    /^\/studio\/(?:editor-assets\/(?!epm-)|opentv-app\/assets\/)[\w.-]+-(?:[\w-]{8}|[a-f0-9]{64})\.([a-z0-9]+)$/u.exec(
      path,
    );
  const types = assetTypes.get(match?.[1] ?? "");
  if (!types) return false;
  const media = reply.headersDistinct["content-type"];
  if (media || reply.statusCode !== 304) {
    const type = media?.[0]?.split(";", 1)[0]?.trim().toLowerCase();
    if (media?.length !== 1 || !type || !types.includes(type)) return false;
  }
  const control = reply.headers["cache-control"];
  if (!control || control.includes('"')) return false;
  const directives = control
    .toLowerCase()
    .split(",")
    .map((part) => part.trim());
  return (
    directives.includes("public") &&
    directives.includes("immutable") &&
    !directives.some((part) => /^(?:private|no-store)(?:\s|=|$)/u.test(part))
  );
}

const uuidSegment = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const privateMediaPathPattern = new RegExp(
  `^\\/studio\\/(?:motion-api\\/assets\\/${uuidSegment}\\/versions\\/${uuidSegment}\\/(?:file|thumbnail)|cloud-api\\/assets\\/${uuidSegment}\\/versions\\/${uuidSegment}\\/file|motion-api\\/apps\\/[\\w-]+\\/runs\\/[\\w-]+\\/artifacts\\/[\\w.-]+)$`,
  "iu",
);
const privateMediaTypePattern = /^(?:image|video|audio)\/[a-z0-9.+-]+$/u;
const privateMediaDestinations = new Set(["image", "video", "audio"]);

function appendVary(headers: OutgoingHttpHeaders, token: string) {
  const current = headers["vary"];
  const list = (Array.isArray(current) ? current.join(",") : String(current ?? ""))
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (list.some((part) => part === "*" || part.toLowerCase() === token.toLowerCase())) return;
  headers["vary"] = [...list, token].join(", ");
}

function privateMediaRevalidation(request: IncomingMessage, reply: IncomingMessage) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (![200, 206, 304].includes(reply.statusCode ?? 0) || reply.headers["set-cookie"]) return false;
  // Only embedded media subresources may revalidate; document/iframe/missing-header loads stay no-store so Back never restores signed-out media from bfcache.
  const destinations = request.headersDistinct["sec-fetch-dest"];
  const destination = destinations?.[0]?.trim().toLowerCase();
  if (destinations?.length !== 1 || !destination || !privateMediaDestinations.has(destination)) {
    return false;
  }
  const path = request.url?.split("?", 1)[0] ?? "";
  if (path.includes("..") || !privateMediaPathPattern.test(path)) return false;
  const etags = reply.headersDistinct["etag"];
  if (etags?.length !== 1 || !etags[0]?.trim()) return false;
  const media = reply.headersDistinct["content-type"];
  if (media || reply.statusCode !== 304) {
    const type = media?.[0]?.split(";", 1)[0]?.trim().toLowerCase();
    if (media?.length !== 1 || !type || !privateMediaTypePattern.test(type)) return false;
  }
  const control = reply.headers["cache-control"];
  if (!control || control.includes('"')) return false;
  const directives = control
    .toLowerCase()
    .split(",")
    .map((part) => part.trim());
  return (
    directives.includes("private") &&
    directives.includes("no-cache") &&
    !directives.some((part) => /^(?:public|no-store)(?:\s|=|$)/u.test(part))
  );
}

function responseHeaders(
  reply: IncomingMessage,
  headers: OutgoingHttpHeaders,
  request?: IncomingMessage,
) {
  const hasCacheControl = Boolean(headers["cache-control"]);
  const hasTypeOr304 = Boolean(headers["content-type"] || reply.statusCode === 304);
  if (request && hasCacheControl && hasTypeOr304 && immutableAsset(request, reply)) {
    restrictCaching(headers, "immutable");
    return;
  }
  if (request && hasCacheControl && hasTypeOr304 && privateMediaRevalidation(request, reply)) {
    restrictCaching(headers, "private-revalidate");
    return;
  }
  restrictCaching(headers, false);
}

export function restrictCaching(
  headers: OutgoingHttpHeaders,
  policy: boolean | "immutable" | "private-revalidate" = false,
) {
  delete headers["cdn-cache-control"];
  delete headers["cloudflare-cdn-cache-control"];
  delete headers["surrogate-control"];
  delete headers["access-control-max-age"];
  if (policy === true || policy === "immutable") {
    // Browsers keep these for a year; one day bounds how long the edge serves a withdrawn file without a purge.
    headers["cdn-cache-control"] = "public, max-age=86400";
  } else if (policy === "private-revalidate") {
    // Preserve ETag/304 conditional browser revalidation after real-time workspace auth while keeping bytes out of shared caches (OPEND-6234 / OPEND-10152).
    headers["cache-control"] = "private, no-cache";
    headers["cdn-cache-control"] = "no-store";
    appendVary(headers, "Sec-Fetch-Dest");
  } else {
    headers["cache-control"] = "no-store";
  }
}

function studioVerifier(
  { origin, publicOrigin }: { origin: string; publicOrigin: string },
  signingKey: string,
  value: string | undefined,
) {
  if (!value || !/^[a-f0-9]{64}$/u.test(value)) throw new Error("Invalid " + signingKey);
  const key = createSecretKey(Buffer.from(value, "hex"));
  const host = new URL(origin).host;
  const publicHost = new URL(publicOrigin).host;
  const seen = new Map<string, number>();
  return (request: IncomingMessage) => {
    const { headers, headersDistinct } = request;
    if (
      headers.host !== host ||
      headers["x-forwarded-host"] !== publicHost ||
      headers["x-forwarded-proto"] !== "https" ||
      headers["x-original-uri"] !== request.url ||
      headers["x-od-studio-hop"] !== "1" ||
      headers.forwarded !== undefined ||
      [
        "host",
        "x-forwarded-host",
        "x-forwarded-proto",
        "x-original-uri",
        "origin",
        "cookie",
        "sec-fetch-site",
      ].some((name) => (headersDistinct[name]?.length ?? 0) > 1)
    )
      return;
    const header = request.headersDistinct["x-od-studio-signature"];
    const clients = request.headersDistinct["x-od-studio-client-ip"];
    if (header?.length !== 1 || clients?.length !== 1) return;
    const client = clients[0]!;
    if (client.includes("%") || !isIP(client)) return;
    const match = /^v2\.(\d{10})\.([a-f0-9]{32})\.([a-f0-9]{64})$/u.exec(header[0]!);
    if (!match) return;
    const [, timestamp, nonce, mac] = match;
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - Number(timestamp)) > 60) return;
    const message = [
      "v2",
      timestamp,
      nonce,
      request.method,
      publicOrigin,
      origin,
      request.url,
      client,
    ].join("\n");
    const expected = createHmac("sha256", key).update(message).digest();
    if (!timingSafeEqual(expected, Buffer.from(mac!, "hex"))) return;
    // A timestamp 60 seconds ahead remains valid for up to 120 seconds after receipt.
    for (const [id, expiry] of seen) {
      if (expiry >= now) break;
      seen.delete(id);
    }
    if (seen.size >= 65536 || seen.has(nonce!)) return;
    seen.set(nonce!, now + 120);
    return client;
  };
}

export function sameSiteRouter(env: NodeJS.ProcessEnv) {
  const deployment = env.OD_DEPLOYMENT_ENV;
  if (deployment !== "prod" && deployment !== "test")
    throw new Error("Invalid OD_DEPLOYMENT_ENV for Studio gateway");
  const settings = studioSettings[deployment];
  const other = studioSettings[deployment === "test" ? "prod" : "test"];
  if (env[other.signingKey] !== undefined)
    throw new Error("Unexpected " + other.signingKey + " for " + deployment);
  if (
    env.OD_PROD_FULL_SITE !== "1" ||
    env.OD_PROD_GAME_MOUNT !== "0" ||
    env.OD_PROD_MOTION_MOUNT !== "0" ||
    env.OD_ACCOUNT_ROLLOUT !== "0" ||
    (env.OD_PROD_APP_DELIVERY ?? "0") !== "0" ||
    env.OD_GAME_TEST_OVERLAY === "1" ||
    env.OD_OGSD_GAME_MOUNT === "1" ||
    env.OD_STUDIO_ROUTER_SIGNING_KEY !== undefined ||
    env.OD_APP_ARCHIVE_PREFIX !== undefined ||
    env.OD_APP_STORE !== undefined ||
    env.OD_MOTION_STORE !== undefined ||
    Object.keys(env).some((key) =>
      /^OD_(?:POINTER_DDB_|TEST_|PR_PREVIEW_|GAME_SIGNING_|ASSET_ARCHIVE_)/u.test(key),
    )
  )
    throw new Error(
      "Invalid " + (deployment === "test" ? "Test" : "production") + " Studio gateway settings",
    );
  let site;
  try {
    site = JSON.parse(env.OD_STUDIO_SITE ?? "");
  } catch {
    throw new Error("Invalid OD_STUDIO_SITE");
  }
  const pair = settings.sites.find(
    ({ origin, publicOrigin }) => site?.origin === origin && site.publicOrigin === publicOrigin,
  );
  if (
    !pair ||
    site.proxyChain !== env.OD_PROD_PROXY_CHAIN ||
    env.OD_PROD_PROXY_CHAIN?.split(";").length !== 2 ||
    Object.keys(site).length !== 3
  )
    throw new Error("Invalid OD_STUDIO_SITE");
  return {
    origin: pair.origin,
    publicOrigin: pair.publicOrigin,
    route,
    responseHeaders,
    deployment,
    gameService: settings.gameService,
    verify: studioVerifier(pair, settings.signingKey, env[settings.signingKey]),
  };
}
