import type { IncomingMessage, ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { createGateway, gatewayOwnsPath } from "../../../apps/gateway/src/app.ts";
import { validateRegistry, type GatewayRegistry } from "../../../apps/gateway/src/registry.ts";
import type { SidebarSettings } from "../../../registry/sidebar.ts";
import { isShellLocale } from "../../../registry/shell-locales.ts";

export interface DevGatewayOptions {
  product?: string;
  serviceUrl?: string;
  features?: Record<string, boolean>;
  services?: Record<string, string>;
  sharedSessionCookies?: Readonly<Record<string, string>>;
  home?: string;
  defaultLocale?: string;
  sidebar?: SidebarSettings | false;
}

export function createDevGatewayMiddleware({
  product,
  serviceUrl,
  features,
  services,
  sharedSessionCookies,
  home,
  defaultLocale,
  sidebar,
}: DevGatewayOptions): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const name =
    product === undefined && (serviceUrl !== undefined || features !== undefined)
      ? "local-product"
      : product;
  const registry: GatewayRegistry = {
    products:
      name === undefined
        ? []
        : [
            {
              name,
              ...(serviceUrl !== undefined && { serviceUrl }),
              ...(features !== undefined && { features }),
            },
          ],
    ...(sidebar && { sidebar }),
    ...(services && { services }),
    ...(sharedSessionCookies && { sharedSessionCookies }),
    ...(home !== undefined && { home }),
    ...(isShellLocale(defaultLocale) && { defaultLocale }),
  };
  const problems = validateRegistry(registry);
  if (defaultLocale !== undefined && !registry.defaultLocale)
    problems.push("defaultLocale must be a supported shell locale");
  const prefixes = Object.values(services ?? {})
    .filter((path) => typeof path === "string")
    .map((path) => path.replace(/\/$/, ""));
  for (const prefix of prefixes) {
    if (
      !/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(prefix) ||
      /^\/(?:__od|assets|node_modules)(?:\/|$)/.test(prefix)
    ) {
      problems.push(
        "Each service prefix must be a literal in-app path outside reserved asset paths",
      );
    }
  }
  if (problems.length)
    throw new Error(`Invalid dev gateway configuration:\n${problems.join("\n")}`);
  if (product === undefined) registry.products = [];
  if (!serviceUrl) delete registry.services;
  const app = createGateway({
    registry,
    localRouting: { ...(product && { product }), prefixes },
  });
  const listen = getRequestListener(app.fetch);
  return (req, res, next) => {
    const path = req.url?.split("?", 1)[0] ?? "";
    if (gatewayOwnsPath(path, prefixes)) void listen(req, res);
    else next();
  };
}
