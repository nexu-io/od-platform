import { serveStatic } from "@hono/node-server/serve-static";
import type { Env, MiddlewareHandler } from "hono";

const RESERVED_PATH = /^\/(?:__od|\.well-known|healthz|readyz)(?:\/|$)/;
const ASSET_PATH = /^\/assets(?:\/|$)/;
const HASHED_ASSET = /^\/assets\/[^/]+-[\w-]{8}\.[^/]+$/;

function acceptsHtml(accept: string | undefined): boolean {
  return (
    accept?.split(",").some((entry) => {
      const [mediaType, ...params] = entry.trim().toLowerCase().split(";");
      return (
        mediaType?.trim() === "text/html" &&
        !params.some((param) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(param))
      );
    }) ?? false
  );
}

export function serveShell<E extends Env>(root: string): MiddlewareHandler<E> {
  const file = serveStatic<E>({ root });
  const index = serveStatic<E>({ root, path: "index.html" });

  return async (c, next) => {
    const path = c.req.path;
    if (RESERVED_PATH.test(path)) return next();
    if (path !== "/") {
      const response = await file(c, () => Promise.resolve());
      if (response) {
        let cache = "no-cache";
        if (response.headers.get("Content-Type")?.startsWith("text/html")) cache = "no-store";
        else if (HASHED_ASSET.test(path)) cache = "public, max-age=31536000, immutable";
        response.headers.set("Cache-Control", cache);
        return response;
      }
    }
    if (ASSET_PATH.test(path)) return next();
    c.header("Vary", "Accept", { append: true });
    if (acceptsHtml(c.req.header("Accept"))) {
      const response = await index(c, next);
      response?.headers.set("Cache-Control", "no-store");
      return response;
    }
    return next();
  };
}
