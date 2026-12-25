import { createHash } from "node:crypto";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { productionOrigin } from "../../../registry/production-site.ts";
import { restrictCaching } from "./studio-passthrough.ts";

export const privilegeHeader = "x-od-desktop-privilege";

export function desktopPages(env: NodeJS.ProcessEnv, studioOrigin?: string) {
  const enabled = env.OD_DESKTOP_PRIVILEGE ?? "0";
  if (enabled === "0") return;
  if (
    enabled !== "1" ||
    env.OD_DEPLOYMENT_ENV !== "prod" ||
    env.OD_PROD_FULL_SITE !== "1" ||
    env.OD_PROD_GAME_MOUNT === "1" ||
    env.OD_PROD_MOTION_MOUNT === "1"
  )
    throw new Error("Invalid OD_DESKTOP_PRIVILEGE");
  const path = studioOrigin ? "/studio/media" : "/media";
  const [url, digest, extra] = (env.OD_DESKTOP_WORK_PAGES ?? "").split("=");
  if (
    url !== (studioOrigin ?? productionOrigin) + path ||
    !digest ||
    !/^[a-f0-9]{64}$/u.test(digest) ||
    extra !== undefined
  )
    throw new Error("Invalid OD_DESKTOP_WORK_PAGES");
  return { path, digest };
}

export function desktopTemplate(
  request: IncomingMessage,
  headers: OutgoingHttpHeaders,
  page: NonNullable<ReturnType<typeof desktopPages>>,
  trustedNavigation: boolean,
) {
  delete headers[privilegeHeader];
  if (
    !trustedNavigation ||
    request.method !== "GET" ||
    request.url !== page.path ||
    request.headersDistinct.accept?.length !== 1 ||
    !headers.accept ||
    !headers["sec-fetch-dest"] ||
    !headers["sec-fetch-mode"] ||
    request.headers["cache-control"]?.toLowerCase().includes("only-if-cached") ||
    [
      privilegeHeader,
      "if-match",
      "if-none-match",
      "if-modified-since",
      "if-unmodified-since",
      "if-range",
      "service-worker-navigation-preload",
      "sec-purpose",
      "purpose",
    ].some((name) => request.headers[name] !== undefined)
  )
    return;
  headers["accept-encoding"] = "identity";
  headers["cache-control"] = "no-cache, no-store";
  return page.digest;
}

export function sendDesktopPage(
  reply: IncomingMessage,
  response: ServerResponse,
  headers: OutgoingHttpHeaders,
  digest: string,
) {
  const type = reply.headersDistinct["content-type"];
  const size = Number(reply.headers["content-length"]);
  if (
    reply.statusCode !== 200 ||
    !headers["content-type"] ||
    !headers["content-length"] ||
    type?.length !== 1 ||
    !/^text\/html(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(type[0]!) ||
    !(size > 0 && size <= 1024 * 1024) ||
    [
      privilegeHeader,
      "age",
      "cache-status",
      "cf-cache-status",
      "x-cache",
      "x-cache-hits",
      "warning",
      "content-encoding",
      "content-disposition",
      "content-range",
      "location",
      "refresh",
      "transfer-encoding",
    ].some((name) => reply.headers[name] !== undefined)
  )
    return false;
  void buffer(reply)
    .then((body) => {
      if (response.destroyed) return;
      if (body.length === size && createHash("sha256").update(body).digest("hex") === digest) {
        restrictCaching(headers);
        delete headers.etag;
        delete headers.expires;
        delete headers["last-modified"];
        headers[privilegeHeader] = "studio-v1";
      }
      response.writeHead(200, headers).end(body);
    })
    .catch(() => response.destroy());
  return true;
}
