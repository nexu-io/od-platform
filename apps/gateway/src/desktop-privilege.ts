import type { MiddlewareHandler } from "hono";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { restrictCaching } from "./studio-passthrough.ts";

const shellHeader = "x-od-studio-shell";
const privilegeHeader = "x-od-desktop-privilege";

export const reserved = [shellHeader, privilegeHeader];

export const stripDesktopHeaders: MiddlewareHandler = async (c, next) => {
  for (const name of reserved) if (c.req.raw.headers.has(name)) c.req.raw.headers.delete(name);
  await next();
  for (const name of reserved) if (c.res.headers.has(name)) c.header(name, undefined);
};

const images = ["text-to-image", "image-edit", "remove-background", "image-blend", "relight"];
const videos = ["text-to-video", "image-to-video", "video-camera-control", "video-multi-shot"];
const workPaths = [
  ...images.flatMap((id) => ["/create/" + id, "/design/" + id]),
  ...videos.flatMap((id) => ["/create/" + id, "/cinema/" + id]),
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
  return new Set([prefix + "/", ...workPaths.map((path) => prefix + path)]);
}

function allowedTarget(target: string, pages: ReadonlySet<string>) {
  const [path, query, extra] = target.split("?");
  if (extra !== undefined || !path || !pages.has(path)) return false;
  const seen = new Set<string>();
  for (const pair of query?.split("&") ?? []) {
    const key = pair.slice(0, pair.indexOf("="));
    if (
      seen.has(key) ||
      !(
        /^utm_(?:source|medium|campaign|term|content)=[\w.~-]+$/u.test(pair) ||
        (!path.endsWith("/") && pair === "tab=library")
      )
    )
      return false;
    seen.add(key);
  }
  return true;
}

export function desktopNavigation(
  request: IncomingMessage,
  headers: OutgoingHttpHeaders,
  pages: ReadonlySet<string>,
) {
  const ua = request.headers["user-agent"] ?? "";
  return (
    request.method === "GET" &&
    request.headersDistinct["user-agent"]?.length === 1 &&
    !!headers["user-agent"] &&
    /(?:^| )OpenDesign(?:NextTest)?\/\d+\.\d+\.\d+(?:-[\w.-]+)?(?: |$)/u.test(ua) &&
    /(?:^| )Electron\/\d+\.\d+\.\d+(?:-beta\.\d+)?(?: |$)/u.test(ua) &&
    allowedTarget(request.url ?? "", pages) &&
    request.headersDistinct.accept?.length === 1 &&
    !!headers.accept &&
    !!headers["sec-fetch-dest"] &&
    !!headers["sec-fetch-mode"] &&
    !request.headers["cache-control"]?.toLowerCase().includes("only-if-cached") &&
    ![
      ...reserved,
      "if-match",
      "if-none-match",
      "if-modified-since",
      "if-unmodified-since",
      "if-range",
      "service-worker-navigation-preload",
      "sec-purpose",
      "purpose",
    ].some((name) => request.headers[name] !== undefined)
  );
}

export function markDesktopPage(reply: IncomingMessage, headers: OutgoingHttpHeaders) {
  const type = reply.headersDistinct["content-type"];
  const shell = reply.headersDistinct[shellHeader];
  if (
    reply.statusCode !== 200 ||
    shell?.length !== 1 ||
    shell[0] !== "v1" ||
    reply.headers.connection
      ?.split(",")
      .some((token) => token.trim().toLowerCase() === shellHeader) ||
    !headers["content-type"] ||
    type?.length !== 1 ||
    !/^text\/html(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(type[0]!) ||
    (reply.headers["content-length"] !== undefined &&
      (!headers["content-length"] || Number(reply.headers["content-length"]) === 0)) ||
    [
      privilegeHeader,
      "age",
      "cache-status",
      "cf-cache-status",
      "x-cache",
      "x-cache-hits",
      "warning",
      "content-disposition",
      "content-range",
      "location",
      "refresh",
    ].some((name) => reply.headers[name] !== undefined)
  )
    return;
  restrictCaching(headers);
  delete headers.etag;
  delete headers.expires;
  delete headers["last-modified"];
  headers[privilegeHeader] = "studio-v1";
}
