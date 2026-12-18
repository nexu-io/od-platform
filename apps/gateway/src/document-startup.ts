import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT, releaseScriptId } from "../../../registry/motion-delivery.ts";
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
import type { DocumentAudience } from "./pointers/model.ts";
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
  canLoad: (product: string) => boolean,
) {
  const enabled = new Set(registry.products.map(({ name }) => name));
  const { pathname } = location;
  const atHome = /^\/+$/u.test(pathname);
  if (atHome && legacySettingsLocation(location)) return;
  const [, direct, section, ...rest] = pathname.split("/");
  if (direct?.toLowerCase() === "settings" && rest.every((part) => !part)) {
    if (!section || resolveSettingsSection(section)) return;
  }
  const productRoute = registry.products.find(({ name }) => isProductRoute(name, pathname))?.name;
  const homePath = registry.home?.split(/[?#]/, 1)[0] ?? "";
  const home = registry.products.find(({ name }) => isProductRoute(name, homePath))?.name;
  const homeProduct =
    home && enabled.has(home)
      ? home
      : (registry.products.find(({ name }) => canLoad(name)) ?? registry.products[0])?.name;
  const product = redirect?.product ?? productRoute ?? (atHome ? homeProduct : undefined);
  if (product && enabled.has(product)) return product;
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

const gameValidationWaitMs = 2_000;

async function waitForGame(pending: Promise<void>) {
  const deadline = performance.now() + gameValidationWaitMs;
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pending.then(() => performance.now() < deadline),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), gameValidationWaitMs).unref();
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function renderDocument(
  html: string,
  registry: PublishedRegistry,
  location: URL,
  redirects: ReturnType<typeof compileRedirects>,
  asset: string | undefined,
  nonceAttribute = "",
  campaigns?: Awaited<ReturnType<ReturnType<typeof campaignSource>>>,
  readers?: ReadonlyMap<string, MotionStartupReader>,
  audience?: () => Promise<DocumentAudience | undefined>,
  editorBudget?: "mount" | "core",
) {
  if (!html.includes(ROOT) || !html.includes("</head>")) return;
  if (nonceAttribute) {
    html = html
      .replace("<style data-od-host>", `<style data-od-host${nonceAttribute}>`)
      .replace(/<script id="od-initial-theme"(?=[ >])/u, (tag) => tag + nonceAttribute);
  }
  html = withDefaultLocale(html, registry);
  const settings = jsonScript("od-public-registry", registry);
  const offers = campaigns?.document.campaigns.length
    ? jsonScript(CAMPAIGNS_SCRIPT_ID, {
        ...campaigns.document,
        serverTime: campaigns.serverTime.toISOString(),
      })
    : "";
  const [startup, prepared] = await Promise.all([
    readDocumentStartup(asset),
    Promise.all(
      [...(readers ?? [])].map(async ([app, read]) => [app, await read(audience)] as const),
    ),
  ]);
  const redirect = matchShellRedirect(
    redirects,
    location,
    isInAppPath,
    registry.products.some(({ name }) => isProductRoute(name, location.pathname)),
  );
  function selection() {
    const snapshots = prepared.map(([app, select]) => [app, select()] as const);
    const unavailable = new Set(
      snapshots.flatMap(([app, snapshot]) => (snapshot && "unavailable" in snapshot ? [app] : [])),
    );
    const available = new Set(
      snapshots.flatMap(([app, snapshot]) => (snapshot && !("mismatch" in snapshot) ? [app] : [])),
    );
    const canLoad = (app: string) => {
      if (unavailable.has(app)) return false;
      if (available.has(app)) return true;
      const entry = startup && Object.hasOwn(startup, app) ? startup[app] : undefined;
      return Boolean(entry && (!entry.needsProductService || registry.services?.product));
    };
    return { snapshots, available, unavailable, canLoad };
  }
  let selected = selection();
  const target = selectProduct(location, registry, redirect, selected.canLoad);
  if (target === GAME_PRODUCT && selected.unavailable.has(target)) {
    const index = selected.snapshots.findIndex(([app]) => app === target);
    const game = selected.snapshots[index]?.[1];
    if (
      game &&
      "pending" in game &&
      game.pending instanceof Promise &&
      (await waitForGame(game.pending))
    ) {
      const read = readers?.get(target);
      if (audience && read) prepared[index] = [target, await read(audience)];
      selected = selection();
    }
  }
  const { snapshots, available, unavailable, canLoad } = selected;
  if (
    (target && unavailable.has(target)) ||
    (readers?.size === 1 && unavailable.has(MOTION_PRODUCT))
  )
    return { html, preload: [], unavailable: true, importMapHash: undefined };
  const startupTarget =
    target ??
    (readers?.size === 1 && available.has(MOTION_PRODUCT) && redirect?.product === MOTION_PRODUCT
      ? MOTION_PRODUCT
      : undefined);
  const resolved = snapshots.map(([app, snapshot]) => ({
    app,
    head: motionDocumentHead(snapshot, registry, location, redirect, app, startupTarget),
  }));
  const maps = resolved.flatMap(({ head }) => (head && head !== "mismatch" ? [head] : []));
  const product = startupTarget && canLoad(startupTarget) ? startupTarget : undefined;
  const mapped = maps.find(({ app }) => app === product);
  const remote = resolved.find(({ app }) => app === MOTION_PRODUCT)?.head;
  const start = product ? startup?.[product] : undefined;
  const preload = mapped
    ? []
    : Array.isArray(start?.preload) && !maps.some(({ app }) => app === product)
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
        editorBudget,
      )),
    );
  }
  const map = maps.length
    ? JSON.stringify({
        imports: Object.assign({}, ...maps.map((head) => head.map.imports)),
        scopes: Object.assign({}, ...maps.map((head) => head.map.scopes)),
      })
    : undefined;
  const remoteHead = [
    map ? `<script type="importmap"${nonceAttribute}>${map}</script>` : "",
    ...maps.flatMap((head) => [
      ...head.preload.map((href) => `<link rel="modulepreload" href="${href}" crossorigin>`),
      ...head.styles.map((href) => {
        const viteStyle = head.app === MOTION_PRODUCT && !head.config.styles.includes(href);
        return `<link rel="preload" as="style" href="${href}"${viteStyle ? " crossorigin" : ""}>`;
      }),
      jsonScript(head.configId, head.config),
    ]),
    ...resolved
      .filter(
        ({ app, head }) =>
          unavailable.has(app) || (app !== MOTION_PRODUCT && (!head || head === "mismatch")),
      )
      .map(({ app }) => jsonScript(releaseScriptId(app), null)),
    remote === "mismatch" && !unavailable.has(MOTION_PRODUCT)
      ? '<meta name="od-motion-release-mismatch" content="1">'
      : "",
  ].join("");
  if (remoteHead)
    html = html.replace(
      /<meta charset=[^>]+>/i.test(html) ? /<meta charset=[^>]+>/i : /<head>/i,
      (tag) => tag + remoteHead,
    );
  const loading = mapped ? mapped.loading : start?.loading;
  let css = "";
  if (product && isProductLoadingEntry(loading) && loading.version === "1") {
    css = `<style data-od-host data-od-startup-style${nonceAttribute}>@layer od.startup {${loading.css}}</style>`;
    const route =
      product === MOTION_PRODUCT && isExploreHome(location, registry, redirect)
        ? ' data-od-startup-route="explore"'
        : "";
    const shell = `<div data-od-startup="${product}"${route}>${loading.html}</div>`;
    html = html.replace(ROOT, () => `<div id="root">${shell}</div>`);
  }
  const prefix = registry.shellAssetPrefix;
  if (prefix) {
    html = html.replace(/<script id="od-initial-theme"[^>]*\sdata-od-locales="[^"]*"/u, (tag) =>
      tag.replaceAll("&quot;/assets/", `&quot;${prefix}/assets/`),
    );
  }
  const assets = (markup: string) =>
    prefix ? markup.replace(/(\b(?:src|href)=["'])\/assets\//gu, `$1${prefix}/assets/`) : markup;
  const hints = assets(links.join(""));
  return {
    html: assets(html).replace("</head>", () => `${settings}${offers}${hints}${css}</head>`),
    preload: prefix ? preload.map((path) => prefix + path) : preload,
    unavailable: false,
    importMapHash: map && createHash("sha256").update(map).digest("base64"),
  };
}
