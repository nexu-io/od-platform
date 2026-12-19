import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import {
  createGateway,
  gatewayOwnsPath,
  localDesignIssuer,
  motionApiPrefix,
} from "../../../apps/gateway/src/app.ts";
import { validateRegistry, type GatewayRegistry } from "../../../apps/gateway/src/registry.ts";
import { localSidebar } from "../../../registry/local-sidebar.ts";
import type { SidebarSettings } from "../../../registry/sidebar.ts";
import { isShellLocale } from "../../../registry/shell-locales.ts";
import { type createLocalDesignKey, localOrigin } from "./local-design.ts";
import { createStudioFixture } from "./local-studio-api.ts";

export interface DevGatewayOptions {
  localDesign?: {
    studioShell?: string;
    motionUrl: string;
    origin: string;
    signing: ReturnType<typeof createLocalDesignKey>["signing"];
  };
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
  localDesign,
  product,
  serviceUrl,
  features,
  services,
  sharedSessionCookies,
  home,
  defaultLocale,
  sidebar = product && localSidebar.frames.includes(product) ? localSidebar : false,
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
  const origin = localDesign && localOrigin(localDesign.origin, "localDesign.origin");
  if (localDesign) {
    if (product !== "design" || !serviceUrl || features?.platformSession !== true)
      throw new Error(
        "Set the manifest name to design, serviceUrl to mounted cloud-api and features.platformSession to true",
      );
    if (
      services?.product !== motionApiPrefix ||
      services.auth !== "/auth" ||
      sharedSessionCookies?.motion !== "om_session"
    )
      throw new Error(
        "Set services.product to /motion-api, services.auth to /auth and sharedSessionCookies.motion to om_session",
      );
    localOrigin(localDesign.motionUrl, "localDesign.motionUrl");
    localOrigin(serviceUrl, "serviceUrl");
    if (new Set([localDesign.origin, localDesign.motionUrl, serviceUrl]).size !== 3)
      throw new Error("Run Vite, Motion and Design on separate loopback origins");
    const motionUrl = localDesign.motionUrl;
    registry.products.push({
      name: "motion",
      serviceUrl: motionUrl,
      ...(localDesign.studioShell && { features: { diskless: true } }),
    });
    if (localDesign.studioShell) {
      registry.products.push({ name: "game", serviceUrl: motionUrl });
      registry.sharedSessionCookies = {
        ...sharedSessionCookies,
        game: sharedSessionCookies.motion,
      };
    }
  }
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
    ...(localDesign && {
      designIssuer: localDesignIssuer(localDesign.signing, localDesign.origin),
    }),
    localRouting: { ...(product && { product: localDesign ? "motion" : product }), prefixes },
  });
  const listen = getRequestListener(app.fetch);
  return (req, res, next) => {
    const path = req.url?.split("?", 1)[0] ?? "";
    if (!gatewayOwnsPath(path, prefixes)) return next();
    if (
      origin &&
      (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ||
        req.headersDistinct.host?.length !== 1 ||
        req.headers.host !== origin.host ||
        (req.headers.origin !== undefined && req.headers.origin !== origin.origin))
    ) {
      res.writeHead(403).end();
      return;
    }
    void listen(req, res);
  };
}

export async function startLocalMotionSession({
  origin,
  appUserId,
  workspaceId,
  displayName = appUserId,
  workspaceName = workspaceId,
  studios = false,
}: {
  origin: string;
  appUserId: string;
  workspaceId: string;
  displayName?: string;
  workspaceName?: string;
  studios?: boolean;
}): Promise<{
  motionUrl: string;
  cookie: string;
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}> {
  const { host } = localOrigin(origin, "origin");
  if (![appUserId, workspaceId].every((id) => typeof id === "string" && /^[\w-]{1,128}$/u.test(id)))
    throw new Error(
      "Set appUserId and workspaceId to 1–128 letters, digits, underscores or hyphens",
    );
  const cookie = "om_session=" + randomUUID();
  const activeWorkspace = {
    id: workspaceId,
    externalWorkspaceId: workspaceId,
    name: workspaceName,
    role: "owner",
  };
  const summary = JSON.stringify({
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: appUserId, appUserId, displayName },
    role: "owner",
    scopes: ["projects:read", "projects:write"],
    activeWorkspaceId: workspaceId,
    activeWorkspace,
    workspaces: [activeWorkspace],
  });
  const studioFixture = studios && createStudioFixture(motionApiPrefix);
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (
      req.headersDistinct.host?.length !== 1 ||
      (req.headers.host !== host && req.headers.host !== "127.0.0.1:" + req.socket.localPort) ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)
    )
      return res.writeHead(403).end();
    const path = req.url?.split("?", 1)[0];
    if (path !== "/auth/me" && path !== motionApiPrefix + "/account/summary") {
      if (studioFixture) return studioFixture(req, res, req.headers.cookie === cookie);
      return res.writeHead(404).end();
    }
    if (req.method !== "GET") return res.writeHead(404).end();
    if (req.headers.cookie !== cookie) return res.writeHead(401).end();
    res.writeHead(200, { "Content-Type": "application/json" }).end(summary);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback TCP listener");
  const close = () => server[Symbol.asyncDispose]();
  return {
    motionUrl: "http://127.0.0.1:" + address.port,
    cookie,
    close,
    [Symbol.asyncDispose]: close,
  };
}
