import { createHmac, createSecretKey, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";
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
