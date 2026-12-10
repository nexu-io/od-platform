import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isProductRoute, isInAppPath, isProductLoadingEntry } from "@opendesignai/contracts";
import { legacySettingsLocation, resolveSettingsSection } from "../../../registry/sections.ts";
import { CAMPAIGNS_SCRIPT_ID } from "../../../registry/campaign-schema.ts";
import type { DocumentStartup } from "../../../registry/document-startup.ts";
import {
  matchShellRedirect,
  type compileRedirects,
  type Redirect,
} from "../../../registry/shell-routes.ts";
import type { campaignSource } from "./campaigns.ts";
import { motionDocumentHead, type MotionStartupReader } from "./motion-document.ts";
import type { PublishedRegistry } from "./registry.ts";
import { withDefaultLocale } from "./document-locale.ts";
import { motionRouteLinks } from "./motion-route-startup.ts";

const ROOT = '<div id="root"></div>';

function jsonScript(id: string, data: unknown) {
  return `<script type="application/json" id="${id}">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`;
}

function isPreloadPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/assets/") &&
    /\.m?js$/.test(path) &&
    !/[%\\]|\/\/|\/\./.test(path) &&
    new URL(path, "https://shell.invalid").pathname === path
  );
}

async function readDocumentStartup(asset: string | undefined) {
  if (!asset) return;
  try {
    return JSON.parse(await readFile(asset, "utf8")) as DocumentStartup;
  } catch {
    // fail-open: the shell can mount the product without optional build-time startup metadata.
    return undefined;
  }
}

function selectProduct(
  location: URL,
  registry: PublishedRegistry,
  redirect: Redirect | null,
  startup: DocumentStartup,
) {
  const enabled = new Set(registry.products.map(({ name }) => name));
  const canLoad = (product: string) => {
    if (!Object.hasOwn(startup, product)) return false;
    const entry = startup[product];
    return entry && (!entry.needsProductService || registry.services?.product);
  };
  const { pathname } = location;
  const atHome = /^\/+$/u.test(pathname);
  if (atHome && legacySettingsLocation(location)) return;
  const [, direct, section, ...rest] = pathname.split("/");
  if (direct?.toLowerCase() === "settings" && rest.every((part) => !part)) {
    if (!section || resolveSettingsSection(section)) return;
  }
  const productRoute =
    direct !== undefined && enabled.has(direct) && isProductRoute(direct, pathname);
  const homePath = registry.home?.split(/[?#]/, 1)[0] ?? "";
  const home = registry.products.find(({ name }) => isProductRoute(name, homePath))?.name;
  const homeProduct =
    home && enabled.has(home) ? home : registry.products.find(({ name }) => canLoad(name))?.name;
  const product = redirect?.product ?? (productRoute ? direct : atHome ? homeProduct : undefined);
  if (product && enabled.has(product) && canLoad(product)) return product;
}

function isExploreHome(location: URL, registry: PublishedRegistry, redirect: Redirect | null) {
  if (!registry.products.some(({ name }) => name === MOTION_PRODUCT)) return false;
  const target = new URL(
    redirect?.to ?? (/^\/+$/u.test(location.pathname) ? (registry.home ?? "/") : location.href),
    location,
  );
  return (
    /^\/motion\/explore\/?$/.test(target.pathname) &&
    !location.hash &&
    !target.hash &&
    [location.searchParams, target.searchParams].every(
      (query) =>
        !["page", "editor", "project", "session", "template"].some((name) => query.has(name)) &&
        !["embed", "hostChrome", "templates"].some((name) => query.getAll(name).includes("1")),
    )
  );
}

export async function renderDocument(
  html: string,
  registry: PublishedRegistry,
  location: URL,
  redirects: ReturnType<typeof compileRedirects>,
  asset: string | undefined,
  campaigns?: Awaited<ReturnType<ReturnType<typeof campaignSource>>>,
  motion?: MotionStartupReader,
) {
  if (!html.includes(ROOT) || !html.includes("</head>")) return;
  html = withDefaultLocale(html, registry.defaultLocale);
  const settings = jsonScript("od-public-registry", registry);
  const offers = campaigns?.document.campaigns.length
    ? jsonScript(CAMPAIGNS_SCRIPT_ID, {
        ...campaigns.document,
        serverTime: campaigns.serverTime.toISOString(),
      })
    : "";
  const [startup, motionSnapshot] = await Promise.all([readDocumentStartup(asset), motion?.()]);
  if (motionSnapshot && "unavailable" in motionSnapshot)
    return { html, preload: [], unavailable: true, importMapHash: undefined };
  const redirect = matchShellRedirect(
    redirects,
    location,
    isInAppPath,
    registry.products.some(({ name }) => isProductRoute(name, location.pathname)),
  );
  const remote = motionDocumentHead(motionSnapshot, registry, location, redirect);
  const mapped = remote === "mismatch" ? undefined : remote;
  const product = mapped?.preload.length
    ? MOTION_PRODUCT
    : startup && selectProduct(location, registry, redirect, startup);
  const start = product ? startup?.[product] : undefined;
  const preload = mapped?.preload.length
    ? []
    : Array.isArray(start?.preload) && !(mapped && product === MOTION_PRODUCT)
      ? start.preload.filter(isPreloadPath)
      : [];
  const links = preload.map(
    (href) => `<link rel="modulepreload" href="${href.replaceAll("&", "&amp;")}" crossorigin>`,
  );
  if (!remote && product === MOTION_PRODUCT) {
    links.push(
      ...(await motionRouteLinks(
        start?.explore,
        html,
        preload,
        asset,
        location,
        registry,
        redirect,
      )),
    );
  }
  const remoteHead = mapped
    ? [
        `<script type="importmap">${mapped.map}</script>`,
        ...mapped.preload.map((href) => `<link rel="modulepreload" href="${href}" crossorigin>`),
        ...mapped.styles.map((href) => `<link rel="preload" as="style" href="${href}">`),
        jsonScript(mapped.configId, mapped.config),
      ].join("")
    : remote
      ? '<meta name="od-motion-release-mismatch" content="1">'
      : "";
  if (remoteHead)
    html = html.replace(
      /<meta charset=[^>]+>/i.test(html) ? /<meta charset=[^>]+>/i : /<head>/i,
      (tag) => tag + remoteHead,
    );
  const loading = mapped?.preload.length ? mapped.loading : start?.loading;
  let css = "";
  if (product && isProductLoadingEntry(loading) && loading.version === "1") {
    css = `<style data-od-host data-od-startup-style>@layer od.startup {${loading.css}}</style>`;
    const route =
      product === MOTION_PRODUCT && isExploreHome(location, registry, redirect)
        ? ' data-od-startup-route="explore"'
        : "";
    const shell = `<div data-od-startup="${product}"${route}>${loading.html}</div>`;
    html = html.replace(ROOT, () => `<div id="root">${shell}</div>`);
  }
  return {
    html: html.replace("</head>", () => `${settings}${offers}${links.join("")}${css}</head>`),
    preload,
    unavailable: false,
    importMapHash: mapped && createHash("sha256").update(mapped.map).digest("base64"),
  };
}
