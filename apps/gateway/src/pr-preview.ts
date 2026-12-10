import type { KeyObject } from "node:crypto";
import type { Env, Hono } from "hono";
import {
  isPrPreviewHost,
  isPrPreviewPath,
  PR_PREVIEW_COOKIE,
  PR_PREVIEW_HEADER,
  PR_PREVIEW_HOST,
  PR_PREVIEW_PATH,
} from "../../../registry/pr-preview.ts";
import { noteGatewayRoute } from "./request-observation.ts";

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
  frontend?: (request: Request) => Promise<Response>,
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
    const reserved = isPrPreviewPath(c.req.path);
    const previewHost = isPrPreviewHost(url);
    if (!reserved && !previewHost) return next();
    if (/\bElectron\//iu.test(c.req.header("User-Agent") ?? ""))
      return c.text("404 Not Found", 404, PRIVATE_HEADERS);
    if (
      frontend &&
      (deployment === "test" || deployment === "gr-a") &&
      previewHost &&
      url.host !== PR_PREVIEW_HOST
    ) {
      if (!reserved) return c.text("404 Not Found", 404, PRIVATE_HEADERS);
      noteGatewayRoute(c, "preview.frontend");
      return frontend(c.req.raw);
    }

    if (
      !active ||
      !reserved ||
      url.host !== active.host ||
      !(c.req.path === PR_PREVIEW_PATH || c.req.path.startsWith(`${PR_PREVIEW_PATH}/`))
    )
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

export function stripPrPreviewRequest(headers: Headers): void {
  headers.delete(PR_PREVIEW_HEADER);
  const cookie = headers.get("cookie");
  if (!cookie) return;
  const pairs = cookie.split(";");
  const remaining = pairs.filter((pair) => pair.split("=", 1)[0]?.trim() !== PR_PREVIEW_COOKIE);
  if (remaining.length === pairs.length) return;
  if (remaining.some((pair) => pair.trim())) headers.set("cookie", remaining.join(";"));
  else headers.delete("cookie");
}

export function stripPrPreviewResponse(headers: Headers): void {
  headers.delete(PR_PREVIEW_HEADER);
  const cookies = headers.getSetCookie();
  const remaining = cookies.filter(
    (cookie) => cookie.split("=", 1)[0]?.trim() !== PR_PREVIEW_COOKIE,
  );
  if (remaining.length === cookies.length) return;
  headers.delete("set-cookie");
  for (const cookie of remaining) headers.append("set-cookie", cookie);
}
