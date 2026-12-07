import { readFile } from "node:fs/promises";
import { isInAppPath, isProductLoadingEntry } from "@opendesignai/contracts";
import {
  legacySettingsLocation,
  resolveSettingsSection,
} from "../../shell/src/ui/settings/sections.ts";
import type { DocumentStartup } from "../../../registry/document-startup.ts";
import { matchShellRedirect, type compileRedirects } from "../../../registry/shell-routes.ts";
import type { PublishedRegistry } from "./registry.ts";

const ROOT = '<div id="root"></div>';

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
  redirects: ReturnType<typeof compileRedirects>,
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
  const productRoute = direct !== undefined && enabled.has(direct);
  const redirect = matchShellRedirect(redirects, location, isInAppPath, productRoute);
  const home = registry.home?.split(/[/?#]/, 2)[1];
  const homeProduct =
    home && enabled.has(home) ? home : registry.products.find(({ name }) => canLoad(name))?.name;
  const product = redirect?.product ?? (productRoute ? direct : atHome ? homeProduct : undefined);
  if (product && enabled.has(product) && canLoad(product)) return product;
}

export async function renderDocument(
  html: string,
  registry: PublishedRegistry,
  location: URL,
  redirects: ReturnType<typeof compileRedirects>,
  asset: string | undefined,
) {
  if (!html.includes(ROOT) || !html.includes("</head>")) return;
  const payload = JSON.stringify(registry).replaceAll("<", "\\u003c");
  const settings = `<script type="application/json" id="od-public-registry">${payload}</script>`;
  const startup = await readDocumentStartup(asset);
  const product = startup ? selectProduct(location, registry, redirects, startup) : undefined;
  const start = product ? startup?.[product] : undefined;
  const preload = Array.isArray(start?.preload) ? start.preload.filter(isPreloadPath) : [];
  const links = preload.map(
    (href) => `<link rel="modulepreload" href="${href.replaceAll("&", "&amp;")}" crossorigin>`,
  );
  const loading = start?.loading;
  let css = "";
  if (product && isProductLoadingEntry(loading) && loading.version === "1") {
    css = `<style data-od-host data-od-startup-style>@layer od.startup {${loading.css}}</style>`;
    const shell = `<div data-od-startup="${product}" role="status">${loading.html}</div>`;
    html = html.replace(ROOT, () => `<div id="root">${shell}</div>`);
  }
  return {
    html: html.replace("</head>", () => `${settings}${links.join("")}${css}</head>`),
    preload,
  };
}
