import { overlay } from "../../../registry/game-test-overlay.ts";
import { productionGameShell, productionPreview } from "../../../registry/production-site.ts";
import { realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { DESIGN_PRODUCT } from "./design-test.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import mount from "../../../registry/game-mount.json" with { type: "json" };
import { isProductRoute, isInAppPath, productBasePath } from "@opendesignai/contracts";
import type { Env, MiddlewareHandler } from "hono";
import { STARTUP_ASSET } from "../../../registry/document-startup.ts";
import redirectTable from "../../../registry/redirects.json" with { type: "json" };
import {
  HASHED_ASSET,
  IMMUTABLE_ASSET_CACHE,
  LEGACY_ASSETS_PAGE,
  SHELL_ASSET_PATH,
} from "../../../registry/shell-assets.ts";
import {
  compileRedirects,
  isShellPage,
  matchShellRedirect,
  type RedirectTable,
} from "../../../registry/shell-routes.ts";
import { SOURCE_MAP_PATH } from "../../../registry/source-maps.ts";
import type { AssetArchive } from "./asset-archive.ts";
import { assetMimeType, setAssetHeaders } from "./asset-headers.ts";
import type { campaignSource } from "./campaigns.ts";
import type { readMotionEditorPreload } from "./env.ts";
import { laneCookies } from "./lane-cookies.ts";
import { renderDocument } from "./document-startup.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { withImportMapHash, type MotionStartupReader } from "./motion-document.ts";
import type { DocumentAudience } from "./pointers/model.ts";
import migration from "../../../registry/migration.json" with { type: "json" };
import type { PublishedRegistry } from "./registry.ts";
import { withReleaseMeta } from "./release.ts";
import { laneGame } from "./ogsd.ts";
import { shellCsp, withGameOrigins } from "./shell-csp.ts";
import { isMountedMotionDocument, isVersionedModelBookmark } from "./request-routes.ts";
import { noteGatewayRoute } from "./request-observation.ts";

export interface ShellHeaders {
  preconnectOrigins: readonly string[];
  originAgentCluster: boolean;
  reportShellCsp?: boolean;
  designPreviewOrigin?: string;
  gameModelOrigin?: string;
  gameStorageOrigin?: string;
  documentHeaders?: Readonly<Record<string, string>>;
}

interface ShellOptions extends Partial<ShellHeaders> {
  motionEditorPreload?: ReturnType<typeof readMotionEditorPreload> | undefined;
  testGamePreview?: boolean;
  assetArchive?: AssetArchive | undefined;
  releaseId?: string | undefined;
  requirePointer?: boolean;
  releaseAudience?: (request: Request) => Promise<DocumentAudience | undefined>;
}

export function documentAudience(
  releaseAudience: NonNullable<ShellOptions["releaseAudience"]>,
  audienceRequests: WeakMap<Request, Request>,
) {
  return async (request: Request) => {
    const original = audienceRequests.get(request);
    if (!original) return;
    const deadline = AbortSignal.timeout(1_500);
    try {
      return await Promise.race([
        releaseAudience(
          new Request(original, {
            signal: AbortSignal.any([request.signal, deadline]),
          }),
        ),
        new Promise<undefined>((resolve) =>
          deadline.addEventListener("abort", () => resolve(undefined), { once: true }),
        ),
      ]);
    } catch {
      console.warn("od-platform gateway: release audience unavailable");
      return undefined;
    }
  };
}

const RESERVED_PATH =
  /^\/(?:__od|\.well-known|healthz|readyz|api|auth|mcp|oauth|install\.md|connect|mcp-ui)(?:\/|$)/i;
const RESERVED_MIGRATION_PATHS = [...migration.prefixes, ...migration.paths];
const INVALID_STATIC_PATH = /[%\\]|\/\//;

export const unavailablePage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>OpenDesign is temporarily unavailable</title>
</head>
<body>
  <main>
    <h1>OpenDesign is temporarily unavailable</h1>
    <p>Reload this page in a few moments to try again.</p>
  </main>
</body>
</html>`;

export function acceptsHtml(accept: string | undefined): boolean {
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

export function isWithinRoot(root: string, real: string): boolean {
  const fromRoot = relative(root, real);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

function resolveShellFile(root: string, path: string) {
  try {
    let filename = join(root, path);
    let real = realpathSync(filename);
    if (!isWithinRoot(root, real)) return null;
    let stats = statSync(real);
    if (stats.isDirectory()) {
      filename = join(filename, "index.html");
      real = realpathSync(join(real, "index.html"));
      if (!isWithinRoot(root, real)) return null;
      stats = statSync(real);
    }
    if (SOURCE_MAP_PATH.test(relative(root, real))) return null;
    if (stats.isFile()) return { filename, real, stats };
  } catch {
    // fail-open: a missing static file can fall through to the shell index.
    return undefined;
  }
}

export function serveShell<E extends Env>(
  root: string,
  registry: PublishedRegistry,
  campaigns: ReturnType<typeof campaignSource>,
  headers?: ShellOptions,
  readers?: ReadonlyMap<string, MotionStartupReader>,
): MiddlewareHandler<E> {
  const editorBudget = registry.mountBase ? (headers?.motionEditorPreload ?? "core") : undefined;
  const products = new Set(registry.products.map(({ name }) => name));
  const designSpa = registry.products.some(
    (p) => p.name === DESIGN_PRODUCT && p.features?.platformSession === true,
  );
  const redirects = compileRedirects(
    redirectTable as RedirectTable,
    (name) => products.has(name),
    productBasePath,
  );
  return async (c, next) => {
    const started = performance.now();
    const path = c.req.path;
    if (RESERVED_PATH.test(path) || path.includes("/.")) return next();
    const lowerPath = path.toLowerCase();
    if (
      RESERVED_MIGRATION_PATHS.some(
        (base) => lowerPath === base || lowerPath.startsWith(`${base}/`),
      )
    )
      return next();
    let rootDir: string;
    try {
      rootDir = realpathSync(root);
    } catch {
      return next();
    }
    let file =
      path !== "/" && !INVALID_STATIC_PATH.test(path) ? resolveShellFile(rootDir, path) : undefined;
    const hashed = HASHED_ASSET.test(path) && !INVALID_STATIC_PATH.test(path);
    if (file === null) return next();
    if (!file && headers?.assetArchive && hashed) {
      noteGatewayRoute(c, "shell.asset");
      const archived = await headers.assetArchive(c.req.raw, path);
      if (archived.status === 404) noteGatewayRoute(c, "unmatched");
      return archived;
    }
    const indexPath = join(rootDir, "index.html");
    const location = !file || file.filename === indexPath ? new URL(c.req.url) : undefined;
    const documentPath = location?.pathname ?? path;
    const direct = [...products].find((name) => isProductRoute(name, documentPath));
    const productRoute = Boolean(direct);
    const redirect = location
      ? matchShellRedirect(redirects, location, isInAppPath, productRoute)
      : undefined;
    let notFound = false;
    if (!file) {
      // A product-owned filename can be a document route, not a static asset.
      const ownedRoute =
        productRoute ||
        (redirect?.product === MOTION_PRODUCT && isVersionedModelBookmark(documentPath));
      const productDocument =
        ownedRoute &&
        direct !== GAME_PRODUCT &&
        !documentPath.includes("//") &&
        c.req.method === "GET" &&
        acceptsHtml(c.req.header("Accept"));
      if (extname(path) && ownedRoute) c.header("Vary", "Accept", { append: true });
      if (
        (extname(path) && !productDocument) ||
        (SHELL_ASSET_PATH.test(path) && !LEGACY_ASSETS_PAGE.test(path))
      )
        return next();
      file = resolveShellFile(rootDir, "index.html");
      if (!file) return next();
      notFound =
        registry.mountBase && direct === MOTION_PRODUCT
          ? !isMountedMotionDocument(documentPath)
          : !isShellPage(documentPath) && !productRoute && !redirect;
    }

    const isIndex = file.filename === indexPath;
    if (!notFound) noteGatewayRoute(c, isIndex ? "shell.document" : "shell.asset");
    const startup = isIndex && !notFound ? resolveShellFile(rootDir, STARTUP_ASSET) : undefined;
    const gameDocument =
      !notFound &&
      (registry.ogsdGame || registry.gameTestOidc) &&
      (redirect?.product ?? direct) === GAME_PRODUCT;
    const cover = registry.testOverlay || registry.exitOrigin === overlay.origin;
    const gamePreview =
      registry.shellAssetPrefix === productionGameShell && !cover
        ? productionPreview
        : registry.ogsdGame
          ? cover
            ? overlay.preview
            : laneGame.preview
          : undefined;
    const motionOrigin =
      !notFound && registry.mountBase && direct === MOTION_PRODUCT
        ? registry.exitOrigin
        : undefined;
    const csp =
      isIndex && headers?.reportShellCsp ? shellCsp(gameDocument, motionOrigin) : undefined;
    let rendered;
    if (isIndex && location) {
      const [html, snapshot] = await Promise.all([
        readFile(file.real, "utf8"),
        notFound ? undefined : campaigns(),
      ]);
      let audience: Promise<DocumentAudience | undefined> | undefined;
      rendered = await renderDocument(
        html,
        registry,
        location,
        redirects,
        startup?.real,
        csp?.attribute,
        snapshot,
        notFound &&
          !productRoute &&
          !headers?.requirePointer &&
          (readers?.size ?? 0) <= 1 &&
          readers?.has(MOTION_PRODUCT)
          ? undefined
          : readers,
        headers?.releaseAudience && c.req.method === "GET" && !notFound
          ? () => (audience ??= headers.releaseAudience!(c.req.raw))
          : undefined,
        editorBudget && laneCookies(c.req.raw.headers, true)?.present ? editorBudget : undefined,
      );
      if (!rendered && (headers?.requirePointer || headers?.releaseId))
        rendered = {
          html,
          preload: [],
          unavailable: Boolean(headers.requirePointer),
          importMapHash: undefined,
        };
    }
    let response: Response | void;
    if (rendered) {
      if (rendered.unavailable)
        return c.html(withReleaseMeta(unavailablePage, headers?.releaseId), 503, {
          "Cache-Control": "no-store",
        });
      const showPreview =
        (headers?.testGamePreview || registry.shellAssetPrefix === productionGameShell) &&
        !notFound &&
        (registry.gameTestOidc || (redirect?.product ?? direct) === GAME_PRODUCT);
      const document = showPreview
        ? rendered.html.replace(
            "</head>",
            `<meta name="${mount.previewMeta}" content="${gamePreview ?? (registry.gameTestOidc ? mount.fixedPreviewOrigin : mount.previewOrigin)}"></head>`,
          )
        : rendered.html;
      const html = withReleaseMeta(document, headers?.releaseId);
      response = c.newResponse(c.req.method === "HEAD" ? null : html, notFound ? 404 : 200, {
        "Content-Length": String(Buffer.byteLength(html)),
      });
      for (const href of rendered.preload) {
        response.headers.append("Link", `<${href}>; rel="modulepreload"; crossorigin`);
      }
    } else if (notFound) {
      const document = c.req.method === "HEAD" ? null : await readFile(file.real);
      response = c.newResponse(document, 404, {
        "Content-Length": String(document?.byteLength ?? file.stats.size),
        "Last-Modified": file.stats.mtime.toUTCString(),
      });
    } else {
      response = await serveStatic<E>({ path: file.real })(c, next);
    }
    if (response) {
      const mime = assetMimeType(file.filename) || "application/octet-stream";
      if (mime.startsWith("text/html")) {
        response.headers.set("Content-Type", mime);
        response.headers.set("Cache-Control", "no-store");
        if (headers && (response.ok || notFound) && isIndex) {
          for (const origin of headers.preconnectOrigins ?? []) {
            response.headers.append("Link", `<${origin}>; rel="preconnect"; crossorigin`);
          }
          if (headers.originAgentCluster) response.headers.set("Origin-Agent-Cluster", "?1");
          for (const [name, value] of Object.entries(headers.documentHeaders ?? {})) {
            response.headers.set(name, withImportMapHash(name, value, rendered?.importMapHash));
          }
          const report = "Content-Security-Policy-Report-Only";
          const policy = csp?.policy ?? response.headers.get(report);
          if (cover && policy) {
            response.headers.set(
              report,
              withGameOrigins(
                policy,
                undefined,
                gameDocument ? overlay.storage : overlay.motionStorage,
                gameDocument ? overlay.preview : overlay.motionPreview,
                { mediaStorage: Boolean(gameDocument) },
              ),
            );
          } else if (gameDocument && policy) {
            response.headers.set(
              report,
              withGameOrigins(
                policy,
                headers.gameModelOrigin,
                headers.gameStorageOrigin,
                gamePreview,
              ),
            );
          } else if (csp) {
            response.headers.set(report, csp.policy);
          }
          const designHome =
            documentPath === "/" &&
            isProductRoute(DESIGN_PRODUCT, registry.home?.split(/[?#]/u, 1)[0] ?? "");
          if (
            !notFound &&
            products.has(DESIGN_PRODUCT) &&
            ((redirect?.product ?? direct) === DESIGN_PRODUCT || designHome || designSpa)
          ) {
            for (const name of [report, "Content-Security-Policy"]) {
              const current = response.headers.get(name);
              const frameOrigin = headers.designPreviewOrigin;
              if (current)
                response.headers.set(
                  name,
                  withGameOrigins(current, frameOrigin, undefined, undefined, { selfFrame: true }),
                );
            }
          }
          if (csp) {
            response.headers.set("Cache-Control", "private, no-store");
          }
        }
        const timing = [`odGateway;dur=${(performance.now() - started).toFixed(2)}`];
        const colo = /^[0-9a-f]{16,32}-([a-z]{3})$/i.exec(c.req.header("CF-Ray") ?? "")?.[1];
        const country = c.req.header("CF-IPCountry")?.toUpperCase();
        if (colo) timing.push(`odColo;desc=${colo.toUpperCase()}`);
        if (country && /^(?:[A-Z]{2}|T1)$/.test(country)) timing.push(`odCountry;desc=${country}`);
        response.headers.append("Server-Timing", timing.join(", "));
      } else {
        setAssetHeaders(
          response.headers,
          mime,
          !response.ok ? "no-store" : hashed ? IMMUTABLE_ASSET_CACHE : "no-cache",
        );
      }
    }
    return response;
  };
}
