import type { KeyObject } from "node:crypto";
import type { Env, Hono } from "hono";
import { isPrPreviewHost, PR_PREVIEW_HOST, PR_PREVIEW_PATH } from "../../../registry/pr-preview.ts";

export interface PreviewRoutes<E extends Env> {
  host: string;
  authorization: {
    key: KeyObject;
    verify(request: Request, key: KeyObject): Promise<boolean>;
  };
  routes: Hono<E>;
}

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };

export function registerPreviewRoutes<E extends Env>(
  app: Hono<E>,
  deployment: string,
  preview?: PreviewRoutes<E>,
): void {
  const active =
    deployment === "gr-a" &&
    preview?.host === PR_PREVIEW_HOST &&
    preview.authorization.key.type === "secret" &&
    (preview.authorization.key.symmetricKeySize ?? 0) >= 32
      ? preview
      : undefined;

  app.use(async (c, next) => {
    const url = new URL(c.req.url);
    const path = c.req.path.toLowerCase();
    const reserved = path === PR_PREVIEW_PATH || path.startsWith(`${PR_PREVIEW_PATH}/`);
    if (!reserved && !isPrPreviewHost(url)) return next();

    if (!active || !reserved || url.host !== active.host)
      return c.text("404 Not Found", 404, PRIVATE_HEADERS);
    c.header("Cache-Control", PRIVATE_HEADERS["Cache-Control"]);
    c.header("X-Robots-Tag", PRIVATE_HEADERS["X-Robots-Tag"]);
    if (!(await active.authorization.verify(c.req.raw, active.authorization.key)))
      return c.text("403 Forbidden", 403);
    await next();
    c.header("Cache-Control", PRIVATE_HEADERS["Cache-Control"]);
    c.header("X-Robots-Tag", PRIVATE_HEADERS["X-Robots-Tag"]);
  });

  if (active) {
    app.route(PR_PREVIEW_PATH, active.routes);
    app.all(`${PR_PREVIEW_PATH}/*`, (c) => c.text("404 Not Found", 404, PRIVATE_HEADERS));
  }
}
