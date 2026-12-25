import { createHash } from "node:crypto";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { productionOrigin } from "../../../registry/production-site.ts";
import { restrictCaching } from "./studio-passthrough.ts";

export const privilegeHeader = "x-od-desktop-privilege";

const workPaths = [
  "/create/text-to-image",
  "/create/image-edit",
  "/create/remove-background",
  "/create/image-blend",
  "/create/relight",
  "/create/text-to-video",
  "/create/image-to-video",
  "/create/video-camera-control",
  "/create/video-multi-shot",
  "/design/text-to-image",
  "/design/image-edit",
  "/design/remove-background",
  "/design/image-blend",
  "/design/relight",
  "/cinema/text-to-video",
  "/cinema/image-to-video",
  "/cinema/video-camera-control",
  "/cinema/video-multi-shot",
];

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
  const prefix = studioOrigin ? "/studio" : "";
  const [url, home, work, extra] = (env.OD_DESKTOP_WORK_PAGES ?? "").split(",");
  const digest = /^[a-f0-9]{64}$/u;
  if (
    url !== (studioOrigin ?? productionOrigin) + prefix + "/" ||
    !home ||
    !digest.test(home) ||
    !work ||
    !digest.test(work) ||
    extra !== undefined
  )
    throw new Error("Invalid OD_DESKTOP_WORK_PAGES");
  const pages = new Map([[prefix + "/", home]]);
  for (const path of workPaths) pages.set(prefix + path, work);
  return pages;
}

export function desktopTemplate(
  request: IncomingMessage,
  headers: OutgoingHttpHeaders,
  pages: ReadonlyMap<string, string>,
  trustedNavigation: boolean,
) {
  delete headers[privilegeHeader];
  const digest = pages.get(request.url?.split("?", 1)[0] ?? "");
  if (
    !trustedNavigation ||
    request.method !== "GET" ||
    !digest ||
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
  return digest;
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
