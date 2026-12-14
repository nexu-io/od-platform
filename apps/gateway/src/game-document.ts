import { productBasePath } from "@opendesignai/contracts";
import type { Context, Next } from "hono";
import { GAME_PRODUCT, gamePageTarget, isGameAppAlias } from "../../../registry/game-routing.ts";
import { proxyDocument } from "./response-headers.ts";

const mount = productBasePath(GAME_PRODUCT);

export function gameRequest(path: string, native: boolean, html: boolean) {
  const studio = path === mount || path.startsWith(mount + "/");
  const alias = native && isGameAppAlias(path);
  const known = native && Boolean(gamePageTarget(path, mount));
  const game = known && (html || alias);
  return {
    game,
    document: game || alias || (studio && html),
    vary: studio || (known && !alias),
  };
}

export async function serveGameRequest(
  c: Context,
  next: Next,
  native: boolean,
  shell: boolean,
  html: boolean,
  proxy: (() => Promise<Response>) | undefined,
) {
  const path = new URL(c.req.url).pathname;
  const route = gameRequest(path, native, html);
  if (route.document && shell) {
    if ((!proxy && !route.game) || /\/\/|%2f|%5c/iu.test(path)) return c.notFound();
    if (route.vary) c.header("Vary", "Accept", { append: true });
    return next();
  }
  if (!proxy || (native && isGameAppAlias(path))) return c.notFound();
  const response = await proxyDocument(c.req.raw, proxy);
  if (shell && route.vary) response.headers.append("Vary", "Accept");
  return response;
}
