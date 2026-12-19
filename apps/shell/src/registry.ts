import {
  studioSettings,
  studioMotion,
  studioGame,
  studioOrigin,
  studioTestOrigin,
  studioLegacyTestOrigin,
  studioLinks,
  type StudioApp,
} from "../../../registry/studio.ts";
import {
  productionGameShell,
  productionOrigin,
  productionStudio,
} from "../../../registry/production-site.ts";
import {
  isInAppPath,
  isProductName,
  RESERVED_PRODUCT_NAMES,
  type PublicRegistry,
} from "@opendesignai/contracts";
import {
  gameStudioPath,
  ogsdOrigin,
  overlayOrigin,
  ogsdBase,
  ogsdApi,
} from "../../../registry/ogsd-game.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import migration from "../../../registry/migration.json" with { type: "json" };
import { motionMount, type MotionMount } from "../../../registry/shell-mount.ts";
import { studioDocumentPath } from "./routing/studio-path.ts";
import { shellFetch } from "@opendesignai/shell-sdk";
import {
  readShellRuntimeSettings,
  type ShellRuntimeSettings,
} from "../../../registry/shell-settings.ts";

/**
 * What the shell reads from `/__od/registry`: the contract's public registry and the shell's
 * own settings. The settings are the gateway's and the shell's, not part of the contract
 * (`@opendesignai/contracts` has no type for them); the gateway checks and publishes the same
 * fields (`apps/gateway/src/registry.ts`, docs/shell.md, registry).
 */
export interface ShellRegistry extends PublicRegistry, ShellRuntimeSettings {
  mount?: MotionMount;
  studio?: StudioApp;
  studioLegacyTest?: true;
  exitOrigin?: string;
  testOverlay?: true;
  gameTestOidc?: true;
  ogsdGame?: true;
  pairedGame?: boolean;
  /** Where `/` leads: an in-app path. */
  home?: string;
  /** Named destinations the shell links to, each an in-app path or an `https:` URL. */
  links?: Record<string, string>;
}

/**
 * How long the shell waits for each registry attempt, including the response body.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export const REGISTRY_TIMEOUT_MS = 5_000;
const REGISTRY_RETRY_DELAY_MS = 500;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const shellAssetBase =
  [
    motionMount.shellAssetPrefix,
    productionGameShell,
    studioMotion.shellAssetPrefix,
    studioGame.shellAssetPrefix,
  ].find((prefix) => new URL(import.meta.url).pathname.startsWith(prefix + "/")) ?? "";

const studioDocument = [studioMotion, studioGame].find(
  (app) => app.shellAssetPrefix === shellAssetBase,
);
const registrySelector = 'script#od-public-registry[type="application/json"]';

export function readInlineRegistry(doc: Document): ShellRegistry | undefined {
  const node = doc.querySelector(registrySelector);
  if (!node?.textContent) return;
  try {
    return parsePublicRegistry(JSON.parse(node.textContent));
  } catch {
    // fail-open: A malformed inline registry falls back to the endpoint.
    return undefined;
  }
}

export async function loadRegistry(
  fetchImpl: Fetch = shellFetch,
  timeoutMs: number = REGISTRY_TIMEOUT_MS,
): Promise<ShellRegistry | undefined> {
  if (studioDocument && !studioDocumentPath(location.pathname, studioDocument.mountBase)) return;
  let registry = await readWithDeadline(fetchImpl, timeoutMs);
  if (!registry) {
    await new Promise((resolve) => setTimeout(resolve, REGISTRY_RETRY_DELAY_MS));
    registry = await readWithDeadline(fetchImpl, timeoutMs);
    if (!registry) console.warn("[od-shell] /__od/registry unavailable after retry");
  }
  if ((registry?.mount || registry?.studio) && typeof document !== "undefined") {
    // Independently bundled SDK instances read the gateway settings from the document.
    const { mount, ...settings } = registry;
    const node = document.createElement("script");
    node.type = "application/json";
    node.id = "od-public-registry";
    node.textContent = JSON.stringify({
      ...settings,
      ...(registry.studio ? studioSettings(registry.studio, registry.exitOrigin) : mount),
    });
    const previous = document.querySelector(registrySelector);
    if (previous) previous.replaceWith(node);
    else document.head.append(node);
  }
  return registry;
}

async function readWithDeadline(fetchImpl: Fetch, timeoutMs: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
      controller.abort();
    }, timeoutMs);
  });
  try {
    // The race covers the body too, and a fetch that ignores the abort signal.
    return await Promise.race([read(fetchImpl, controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function read(fetchImpl: Fetch, signal: AbortSignal): Promise<ShellRegistry | undefined> {
  try {
    const res = await fetchImpl(
      (studioDocument?.serviceBase ?? shellAssetBase) + "/__od/registry",
      { signal, cache: "no-store" },
    );
    if (!res.ok) return;
    return parsePublicRegistry(await res.json());
  } catch {
    // fail-open: The caller retries an unavailable registry.
    return undefined;
  }
}

/**
 * Reads the gateway's payload defensively. A payload without a `products` list of named
 * entries is unusable. Otherwise each part is checked on its
 * own: entries whose name is not a product name (so not a safe path segment), is reserved
 * (`RESERVED_PRODUCT_NAMES`: the gateway refuses those, so one here is not from it) or repeats
 * an earlier one are dropped, as are feature values other than booleans, a `home` that is not
 * an in-app path and links `isRegistryLink` refuses.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export function parsePublicRegistry(value: unknown): ShellRegistry | undefined {
  if (!isObject(value) || !Array.isArray(value.products)) return;
  const entries = value.products;
  if (!entries.every((entry) => isObject(entry) && typeof entry.name === "string")) {
    return undefined;
  }
  const registry: ShellRegistry = { products: [] };
  const names = new Set<string>();
  for (const { name, features } of entries as { name: string; features?: unknown }[]) {
    if (!isProductName(name) || RESERVED_PRODUCT_NAMES.has(name) || names.has(name)) continue;
    names.add(name);
    const switches = pick(features, (v): v is boolean => typeof v === "boolean");
    registry.products.push(switches ? { name, features: switches } : { name });
  }
  if (value.gameTestOidc === true) registry.gameTestOidc = true;
  if (isInAppPath(value.home)) registry.home = value.home;
  const links = pick(value.links, isRegistryLink);
  if (links) registry.links = links;
  Object.assign(registry, readShellRuntimeSettings(value, isInAppPath).settings);
  if (value.studio !== undefined || studioDocument) {
    const app = [studioMotion, studioGame].find((item) => item.studio === value.studio);
    const origin = globalThis.location?.origin;
    if (!app || (origin !== studioOrigin && !studioTestOrigin(origin))) return;
    const binding = studioSettings(app.studio, origin);
    if (
      (studioDocument && studioDocument !== app) ||
      !studioDocumentPath(location.pathname, app.mountBase) ||
      entries.length !== 1 ||
      registry.products[0]?.name !== app.studio ||
      value.mountBase !== app.mountBase ||
      value.exitOrigin !== binding.exitOrigin ||
      value.home !== app.home ||
      value.serviceBase !== app.serviceBase ||
      value.servicePrefix !== app.servicePrefix ||
      value.shellAssetPrefix !== app.shellAssetPrefix ||
      registry.services?.product !== app.services.product ||
      registry.services.auth !== app.services.auth ||
      value.gameTestOidc !== undefined ||
      value.testOverlay !== binding.testOverlay ||
      (app === studioGame
        ? value.ogsdGame !== true || value.pairedGame !== false
        : value.ogsdGame !== undefined || value.pairedGame !== undefined)
    )
      return;
    registry.studio = app.studio;
    registry.exitOrigin = binding.exitOrigin;
    if (binding.testOverlay) registry.testOverlay = true;
    registry.services = binding.services;
    registry.links = studioLinks(registry.links, app.studio);
    if (app === studioMotion) registry.mount = binding;
    else {
      registry.ogsdGame = true;
      registry.pairedGame = false;
    }
    return registry;
  }
  if (value.ogsdGame === true) {
    const origin = globalThis.location?.origin;
    const prod = origin === productionOrigin;
    const independent =
      prod || (value.testOverlay === true && value.shellAssetPrefix === productionGameShell);
    const legacyTest =
      value.studioLegacyTest === true &&
      independent &&
      origin === studioLegacyTestOrigin &&
      value.exitOrigin === origin;
    if (
      (value.testOverlay === true
        ? origin !== overlayOrigin && !legacyTest
        : !prod && origin !== ogsdOrigin) ||
      !(independent ? productionStudio(location.pathname) : gameStudioPath(location.pathname)) ||
      value.shellAssetPrefix !==
        (independent ? productionGameShell : motionMount.shellAssetPrefix) ||
      registry.products.length !== 1 ||
      registry.products[0]?.name !== GAME_PRODUCT ||
      registry.services?.product !== ogsdApi ||
      registry.services.auth !== "/auth" ||
      value.mountBase ||
      registry.gameTestOidc
    )
      return;
    registry.ogsdGame = true;
    if (legacyTest) registry.studioLegacyTest = true;
    if (independent) registry.pairedGame = value.pairedGame === true;
    registry.home = ogsdBase;
  }
  if (value.mountBase === undefined) return registry;
  const { mountBase, servicePrefix, shellAssetPrefix } = motionMount;
  const { exitOrigin, serviceBase } = value;
  const productApi = migration.prefixes.find((path) => path === mountBase + "-api");
  if (
    !productApi ||
    value.mountBase !== mountBase ||
    value.servicePrefix !== servicePrefix ||
    value.shellAssetPrefix !== shellAssetPrefix ||
    serviceBase !== servicePrefix ||
    typeof exitOrigin !== "string" ||
    exitOrigin !== globalThis.location?.origin ||
    !/^https?:\/\//u.test(exitOrigin)
  )
    return;
  registry.mount = { ...motionMount, exitOrigin, serviceBase };
  registry.products = registry.products.filter(({ name }) => name === MOTION_PRODUCT);
  delete registry.gameTestOidc;
  registry.home = mountBase;
  registry.services = {
    ...registry.services,
    product: servicePrefix + productApi,
    auth: servicePrefix + "/auth",
  };
  registry.links = {
    ...registry.links,
    pricing: "/settings/subscription",
    billingConsole: "/settings/subscription",
  };
  return registry;
}

/** The gateway's rule for a value `links` may hold: an in-app path or an `https:` URL. */
function isRegistryLink(value: unknown): value is string {
  return isInAppPath(value) || (typeof value === "string" && /^https:\/\/[^/\\]/.test(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pick<T>(value: unknown, keep: (v: unknown) => v is T): Record<string, T> | undefined {
  if (!isObject(value)) return undefined;
  const out: Record<string, T> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key !== "__proto__" && keep(entry)) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
