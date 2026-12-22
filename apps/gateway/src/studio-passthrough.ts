import { createHmac, createSecretKey, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

const origin = "https://studio-origin.open-design.ai";
const publicOrigin = "https://open-design.ai";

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

function studioVerifier(value: string | undefined) {
  if (!value || !/^[a-f0-9]{64}$/u.test(value))
    throw new Error("Invalid OD_STUDIO_SAME_SITE_SIGNING_KEY");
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
      headersDistinct["x-forwarded-for"]?.[0]?.split(",").length !== 2 ||
      !headers["cf-connecting-ip"] ||
      headers["x-od-studio-hop"] !== "1" ||
      headers.forwarded !== undefined ||
      [
        "host",
        "x-forwarded-host",
        "x-forwarded-for",
        "x-forwarded-proto",
        "x-original-uri",
        "cf-connecting-ip",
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
  if (
    env.OD_DEPLOYMENT_ENV !== "prod" ||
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
    throw new Error("Invalid production Studio gateway settings");
  let site;
  try {
    site = JSON.parse(env.OD_STUDIO_SITE ?? "");
  } catch {
    throw new Error("Invalid OD_STUDIO_SITE");
  }
  if (
    site?.origin !== origin ||
    site.publicOrigin !== publicOrigin ||
    site.proxyChain !== env.OD_PROD_PROXY_CHAIN ||
    env.OD_PROD_PROXY_CHAIN?.split(";").length !== 2 ||
    Object.keys(site).length !== 3
  )
    throw new Error("Invalid OD_STUDIO_SITE");
  return {
    origin,
    publicOrigin,
    route,
    verify: studioVerifier(env.OD_STUDIO_SAME_SITE_SIGNING_KEY),
  };
}
