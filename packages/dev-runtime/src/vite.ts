import { readFileSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isInAppPath,
  isPlainObject,
  isProductName,
  RESERVED_PRODUCT_NAMES,
} from "@opendesignai/contracts";
import { getMimeType } from "hono/utils/mime";
import { searchForWorkspaceRoot, type Plugin } from "vite";
import { acceptsHtml, isWithinRoot } from "../../../apps/gateway/src/shell.ts";
import { createDevGatewayMiddleware, type DevGatewayOptions } from "./gateway.ts";
import { localOrigin } from "./local-design.ts";
import { checkDevNegotiation, formatNegotiationDiagnostics } from "./negotiation.ts";
import { readShellMeta } from "./shell-meta.ts";

const SHELL_BASE = "/__od/shell/";
const PRODUCTS_PATH = "/__od/dev/products.json";
const STATUS_PATH = "/__od/dev/status";

export interface OdDevShellOptions extends Omit<DevGatewayOptions, "product"> {
  manifestPath?: string;
  entry: string;
  strictNegotiation?: boolean;
  shellBase?: typeof SHELL_BASE;
}

export function odDevShell({
  manifestPath = "open-design.json",
  entry,
  strictNegotiation = false,
  shellBase = SHELL_BASE,
  ...gatewayOptions
}: OdDevShellOptions): Plugin {
  if (!isInAppPath(entry)) throw new Error("odDevShell entry must be a same-origin Vite URL");
  if (shellBase !== SHELL_BASE) throw new Error(`odDevShell shellBase must be ${SHELL_BASE}`);

  return {
    name: "od:dev-shell",
    apply: "serve",
    config(config) {
      const root = resolve(config.root ?? ".");
      return {
        appType: "custom",
        server: {
          fs: { allow: [searchForWorkspaceRoot(root), root, dirname(resolve(root, manifestPath))] },
        },
      };
    },
    async configureServer(server) {
      const { root, logger, server: binding } = server.config;
      if (gatewayOptions.localDesign) {
        const origin = localOrigin(gatewayOptions.localDesign.origin, "localDesign.origin");
        if (
          binding.host !== origin.hostname ||
          binding.port !== Number(origin.port) ||
          !binding.strictPort ||
          binding.https ||
          binding.middlewareMode
        )
          throw new Error(
            `Set Vite server.host to ${origin.hostname}, port to ${origin.port} and strictPort to true. Disable HTTPS and middlewareMode for local Design.`,
          );
      }
      const file = resolve(root, manifestPath);
      const displayPath = relative(root, file).split(sep).join("/");
      const shell = readShellMeta();
      const shellDir = await realpath(
        gatewayOptions.localDesign?.studioShell ||
          fileURLToPath(new URL("./shell/", import.meta.url)),
      );
      const html = (await readFile(join(shellDir, "index.html"), "utf8")).replaceAll(
        /<script(?=[^>]*\bsrc="\/__od\/shell\/)/g,
        "<script vite-ignore",
      );

      function refresh() {
        const { manifest, readProblem } = readManifest(file);
        const diagnostics = checkDevNegotiation(manifest, shell, {
          manifestPath: displayPath,
          productContractsVersion: installedContractsVersion(file),
          hasProductService: Boolean(gatewayOptions.serviceUrl && gatewayOptions.services?.product),
          readProblem,
        });
        const message = formatNegotiationDiagnostics(diagnostics);
        if (strictNegotiation && !diagnostics.negotiation.load) throw new Error(message);
        logger[diagnostics.level](message);
        const name = isPlainObject(manifest) ? manifest.name : undefined;
        const product =
          typeof name === "string" && isProductName(name) && !RESERVED_PRODUCT_NAMES.has(name)
            ? name
            : undefined;
        return {
          diagnostics,
          products: product ? [{ manifest, entryUrl: entry, manifestPath: displayPath }] : [],
          gateway: createDevGatewayMiddleware({ ...gatewayOptions, ...(product && { product }) }),
        };
      }

      let current = refresh();
      let closing = false;
      server.watcher.add(file).on("all", (event, path) => {
        if (closing || path !== file || !["add", "change", "unlink"].includes(event)) return;
        try {
          current = refresh();
        } catch (error) {
          logger.error(error instanceof Error ? error.message : String(error));
          if (strictNegotiation) {
            closing = true;
            process.exitCode = 1;
            void server.close().catch((closeError: unknown) => {
              logger.error(`Could not close the development server: ${String(closeError)}`);
            });
          }
          return;
        }
        server.ws.send({ type: "full-reload", path: "*" });
      });

      server.middlewares.use((req, res, next) => {
        const path = requestPath(req);
        if (path === PRODUCTS_PATH) {
          const { devRuntimeVersion, contractsVersion } = shell;
          sendJson(req, res, { devRuntimeVersion, contractsVersion, products: current.products });
        } else if (path === STATUS_PATH) {
          sendJson(req, res, current.diagnostics);
        } else if (
          gatewayOptions.localDesign?.studioShell &&
          /^\/design-system\/providers\/[\w/-]+\.svg$/.test(path)
        ) {
          void sendShellAsset(req, res, shellDir, path.slice(1)).catch(next);
        } else if (path.startsWith(shellBase) || path === shellBase.slice(0, -1)) {
          void sendShellAsset(req, res, shellDir, path.slice(shellBase.length)).catch(next);
        } else {
          current.gateway(req, res, next);
        }
      });

      return () => {
        server.middlewares.use((req, res, next) => {
          const path = requestPath(req);
          if (
            !isRead(req) ||
            !acceptsHtml(req.headers.accept) ||
            !path.startsWith("/") ||
            extname(path) ||
            /^\/(?:assets|__od|node_modules|\.well-known)(?:\/|$)|^\/@/.test(path)
          )
            return next();

          const url = req.url ?? path;
          void server
            .transformIndexHtml(url, html)
            .then((transformed) => {
              res.setHeader("Vary", "Accept");
              send(req, res, "text/html; charset=utf-8", "no-store", transformed);
            })
            .catch(next);
        });
      };
    },
  };
}

function readManifest(file: string): { manifest: unknown; readProblem?: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { manifest: null, readProblem: "Could not read the manifest file" };
  }
  try {
    return { manifest: JSON.parse(text) as unknown };
  } catch {
    return { manifest: null, readProblem: "The manifest must contain valid JSON" };
  }
}

function installedContractsVersion(file: string): string | undefined {
  const require = createRequire(file);
  try {
    const pkg = JSON.parse(
      readFileSync(require.resolve("@opendesignai/contracts/package.json"), "utf8"),
    ) as { version: string };
    return pkg.version;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND") return;
    throw error;
  }
}

function requestPath(req: IncomingMessage): string {
  return req.url?.split("?", 1)[0] ?? "";
}

function isRead(req: IncomingMessage): boolean {
  return req.method === "GET" || req.method === "HEAD";
}

function send(
  req: IncomingMessage,
  res: ServerResponse,
  type: string,
  cache: string,
  body: string | Buffer,
): void {
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", cache);
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendJson(req: IncomingMessage, res: ServerResponse, body: unknown): void {
  if (!isRead(req)) {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  send(req, res, "application/json; charset=utf-8", "no-store", JSON.stringify(body));
}

async function sendShellAsset(
  req: IncomingMessage,
  res: ServerResponse,
  root: string,
  path: string,
): Promise<void> {
  if (!isRead(req)) {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const file = await shellAsset(root, path);
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  send(req, res, getMimeType(file) ?? "application/octet-stream", "no-cache", await readFile(file));
}

async function shellAsset(root: string, path: string): Promise<string | undefined> {
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.includes("\\") || decoded.split("/").some((part) => !part || part.startsWith(".")))
      return;
    const file = await realpath(resolve(root, decoded));
    if (isWithinRoot(root, file) && (await stat(file)).isFile()) return file;
  } catch {
    // fail-open: missing or unreadable assets return 404.
    return;
  }
}
