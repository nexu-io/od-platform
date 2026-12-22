import { createHmac, createSecretKey, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import testConfig from "../../../registry/studio-test.json" with { type: "json" };
import { studioAssets, studioRoot, within } from "../../../registry/studio.ts";

export function studioTarget(raw: string) {
  const path = raw.split("?", 1)[0] ?? "";
  if (Buffer.byteLength(path) > 8192) return "too-long";
  if (raw.includes("#") || !(within(path, studioRoot) || within(path, studioAssets)))
    return "invalid";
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

export function studioVerifier(value: string | undefined) {
  if (!value || !/^[a-f0-9]{64}$/u.test(value))
    throw new Error("Invalid OD_STUDIO_ROUTER_SIGNING_KEY");
  const key = createSecretKey(Buffer.from(value, "hex"));
  const seen = new Map<string, number>();
  return (request: IncomingMessage, publicOrigin: string, host: string) => {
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
      "https://" + host,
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

export function sameSiteRouter(value: string | undefined, preview: string | undefined) {
  if (value === undefined) return;
  if (!/^[a-f0-9]{64}$/u.test(value) || value === preview)
    throw new Error("Invalid OD_STUDIO_SAME_SITE_SIGNING_KEY");
  return { origin: new URL(testConfig.sameSiteOrigin), verify: studioVerifier(value) };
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
  // Game copies unversioned epm-* media into the same directory as Vite output.
  const match =
    /^\/studio\/editor-assets\/(?!epm-)[\w.-]+-(?:[\w-]{8}|[a-f0-9]{64})\.([a-z0-9]+)$/u.exec(path);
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

export function sameSiteResponseHeaders(
  reply: IncomingMessage,
  headers: OutgoingHttpHeaders,
  request?: IncomingMessage,
) {
  delete headers["cdn-cache-control"];
  delete headers["cloudflare-cdn-cache-control"];
  delete headers["surrogate-control"];
  delete headers["access-control-max-age"];
  if (
    request &&
    headers["cache-control"] &&
    (headers["content-type"] || reply.statusCode === 304) &&
    immutableAsset(request, reply)
  )
    headers["cdn-cache-control"] = "no-store";
  else headers["cache-control"] = "no-store";
}
