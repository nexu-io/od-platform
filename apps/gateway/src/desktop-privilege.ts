import { createHash } from "node:crypto";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { productionOrigin } from "../../../registry/production-site.ts";
import { restrictCaching } from "./studio-passthrough.ts";

export const privilegeHeader = "x-od-desktop-privilege";

export function desktopPages(env: NodeJS.ProcessEnv, studioOrigin?: string) {
  const enabled = env.OD_DESKTOP_PRIVILEGE ?? "0";
  if (enabled === "0") return;
  if (enabled !== "1" || env.OD_DEPLOYMENT_ENV !== "prod" || env.OD_PROD_FULL_SITE !== "1")
    throw new Error("Invalid OD_DESKTOP_PRIVILEGE");
  const pages = new Map<string, string>();
  const origin = studioOrigin ?? productionOrigin;
  const prefix = studioOrigin ? "/studio/editor/" : "/editor/";
  for (const entry of (env.OD_DESKTOP_WORK_PAGES ?? "").split(",")) {
    const [url, digest, extra] = entry.split("=");
    if (
      !url?.startsWith(origin + prefix) ||
      !/^[\w-]+$/u.test(url.slice((origin + prefix).length)) ||
      !digest ||
      !/^[a-f0-9]{64}$/u.test(digest) ||
      extra !== undefined ||
      pages.has(url.slice(origin.length))
    )
      throw new Error("Invalid OD_DESKTOP_WORK_PAGES");
    pages.set(url.slice(origin.length), digest);
  }
  return pages;
}

export function desktopTemplate(request: IncomingMessage, pages: ReadonlyMap<string, string>) {
  const { headers } = request;
  if (
    request.method !== "GET" ||
    headers["service-worker-navigation-preload"] !== undefined ||
    headers["sec-purpose"] !== undefined ||
    headers.purpose !== undefined
  )
    return;
  return pages.get(request.url ?? "");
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
    type?.length !== 1 ||
    !/^text\/html(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(type[0]!) ||
    !(size > 0 && size <= 1024 * 1024) ||
    [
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
        delete headers["last-modified"];
        headers[privilegeHeader] = "studio-v1";
      }
      response.writeHead(200, headers).end(body);
    })
    .catch(() => response.destroy());
  return true;
}
