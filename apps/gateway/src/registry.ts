import { studioSettings, studioLinks, type StudioApp } from "../../../registry/studio.ts";
import {
  GAME_FIXTURE_LINK,
  GAME_FIXTURE_FEATURE,
  GAME_FIXTURE_ORIGIN,
} from "../../../registry/game-fixture.ts";
import { gameTestSite } from "./ogsd.ts";
import type { MotionMount } from "./motion-mount.ts";
import { fixedGame, GAME_PARTITION, GAME_TEST_SERVICE } from "./game-mount.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { motionPartition } from "./rehearsal.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import {
  isInAppPath,
  isProductName,
  RESERVED_PRODUCT_NAMES,
  toPublicRegistry,
  type ProductRegistry,
  type PublicRegistry,
} from "@opendesignai/contracts";
import {
  readShellRuntimeSettings,
  type ShellRuntimeSettings,
} from "../../../registry/shell-settings.ts";
import migration from "../../../registry/migration.json" with { type: "json" };
import { PR_PREVIEW_COOKIE } from "../../../registry/pr-preview.ts";

/**
 * The shell's own settings for an environment, kept in the registry file next to `products`
 * (docs/shell.md, registry). They are the gateway's and the shell's, not part of the contract:
 * `@opendesignai/contracts` has no type for them, so changing them touches only the two apps.
 * The shell reads the same fields with the same rules (`apps/shell/src/registry.ts`).
 */
interface ShellSettings extends ShellRuntimeSettings {
  /** Where `/` leads: an in-app path (`/motion/explore`). */
  home?: string;
  /** Named destinations the shell links to, each an in-app path or an `https:` URL. */
  links?: Record<string, string>;
}

/** The registry file: the contract's products and app-specific settings. */
export type GatewayRegistry = ProductRegistry &
  ShellSettings & {
    sharedSessionCookies?: Readonly<Record<string, string>>;
    isolatedSessionCookiePrefixes?: Readonly<Record<string, string>>;
    motionDelivery?: "import-map";
    motionTestPartition?: string;
    gameCatalogueOwner?: typeof GAME_PRODUCT;
    appDelivery?: string[];
    gameTestPartition?: string;
  };

/** What `/__od/registry` returns: the contract's public registry and the shell's settings. */
export type PublishedRegistry = PublicRegistry &
  ShellSettings &
  Partial<Omit<MotionMount, "gameService" | "studio">> & {
    serviceBase?: string;
    gameTestOidc?: true;
    studio?: StudioApp;
    studioLegacyTest?: true;
  };

function mountRegistry(registry: PublishedRegistry, mount: MotionMount) {
  const { servicePrefix, shellAssetPrefix, mountBase, exitOrigin } = mount;
  registry.defaultLocale ??= "zh-CN";
  Object.assign(registry, {
    servicePrefix,
    shellAssetPrefix,
    mountBase,
    exitOrigin,
    serviceBase: servicePrefix,
  });
  registry.services = {
    ...registry.services,
    product: servicePrefix + "/motion-api",
    auth: servicePrefix + "/auth",
  };
}

export function publishMount(
  registry: PublishedRegistry,
  mount: MotionMount | undefined,
  publicOrigin?: string,
) {
  if (mount) mountRegistry(registry, mount);
  if (!publicOrigin) return;
  const app = mount ? MOTION_PRODUCT : GAME_PRODUCT;
  Object.assign(registry, studioSettings(app, publicOrigin), {
    links: studioLinks(registry.links, app),
  });
}

const LINK_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
const FEATURE_KEY = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const COOKIE_PREFIX = /^[A-Za-z0-9][A-Za-z0-9_-]*[_-]$/;

/**
 * True for a value `links` may hold: an in-app path or an `https:` URL.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export function isRegistryLink(value: unknown): value is string {
  return isInAppPath(value) || (typeof value === "string" && /^https:\/\/[^/\\]/.test(value));
}

/**
 * The payload of `/__od/registry`, built field by field from an allowlist: the products through
 * the contract's `toPublicRegistry()`, then a `home` that is an in-app path and the links
 * `isRegistryLink` accepts. Nothing else in the file reaches the browser.
 */
export function publishRegistry(
  registry: GatewayRegistry,
  localProduct?: string,
): PublishedRegistry {
  const result: PublishedRegistry = toPublicRegistry(registry);
  const local = registry.products.find(
    ({ name, serviceUrl }) => name === localProduct && !serviceUrl,
  );
  if (local) {
    const { name, features } = local;
    result.products.push(features ? { name, features } : { name });
  }
  if (isInAppPath(registry.home)) result.home = registry.home;
  const links = isObject(registry.links)
    ? Object.fromEntries(
        Object.entries(registry.links).filter(
          ([name, link]) => name !== "__proto__" && isRegistryLink(link),
        ),
      )
    : {};
  if (Object.keys(links).length > 0) result.links = links;
  return { ...result, ...readShellRuntimeSettings({ ...registry }, isInAppPath).settings };
}

/**
 * Checks a registry file (`registry/products.json`) before the gateway serves it. The gateway
 * refuses to start on a bad file instead of publishing part of it; every problem is listed.
 */
export function validateRegistry(value: unknown): string[] {
  if (!isObject(value) || !Array.isArray(value.products)) {
    return ["the registry must be an object with a `products` array"];
  }
  const problems: string[] = [];
  const names = new Set<string>();
  const servicesForDelivery = new Set<string>();
  /** Where the services are (`serviceHosts`), with the entry of each: never to be published. */
  const services = new Map<string, string>();
  value.products.forEach((entry: unknown, index) => {
    const at = `products[${index}]`;
    if (!isObject(entry)) {
      problems.push(`${at} must be an object`);
      return;
    }
    const reserved =
      typeof entry.name === "string" ? RESERVED_PRODUCT_NAMES.get(entry.name) : undefined;
    if (typeof entry.name !== "string" || !isProductName(entry.name)) {
      problems.push(`${at}.name must be a product name (a manifest \`name\`)`);
    } else if (reserved) {
      problems.push(`${at}.name ${entry.name} is reserved: ${reserved}`);
    } else if (migration.legacyApiSegments.includes(entry.name)) {
      problems.push(`${at}.name ${entry.name} is reserved for Motion's legacy API`);
    } else if (names.has(entry.name)) {
      problems.push(`${at}.name ${entry.name} is listed more than once`);
    } else {
      names.add(entry.name);
    }
    if ("serviceUrl" in entry) {
      const service = parseServiceUrl(entry.serviceUrl);
      if (!service) {
        problems.push(`${at}.serviceUrl must be an http: or https: URL`);
      } else if (service.username || service.password) {
        problems.push(`${at}.serviceUrl must have no username or password`);
      } else if (/[?#]/.test(service.href)) {
        problems.push(
          `${at}.serviceUrl must have no query or fragment: the gateway forwards the request's own`,
        );
      } else {
        if (typeof entry.name === "string") servicesForDelivery.add(entry.name);
        for (const host of serviceHosts(service)) {
          if (!services.has(host)) services.set(host, `${at} (${String(entry.name)})`);
        }
      }
    }
    if ("features" in entry)
      problems.push(
        ...checkMap(entry.features, `${at}.features`, FEATURE_KEY, isBoolean, "a boolean"),
      );
  });
  if (
    "motionTestPartition" in value &&
    (!motionPartition(value.motionTestPartition) || value.motionDelivery !== "import-map")
  )
    problems.push("motionTestPartition requires the isolated Test Motion archive and import map");
  if ("motionDelivery" in value) {
    if (value.motionDelivery !== "import-map") {
      problems.push('motionDelivery must be "import-map" when set');
    } else if (
      !value.products.some(
        (entry: unknown) =>
          isObject(entry) && entry.name === MOTION_PRODUCT && typeof entry.serviceUrl === "string",
      )
    ) {
      problems.push("motionDelivery requires an enabled Motion product");
    }
  }
  if (
    "gameCatalogueOwner" in value &&
    (value.gameCatalogueOwner !== GAME_PRODUCT || !servicesForDelivery.has(GAME_PRODUCT))
  ) {
    problems.push("gameCatalogueOwner requires game and its enabled service");
  }
  if ("appDelivery" in value) {
    if (
      !Array.isArray(value.appDelivery) ||
      new Set(value.appDelivery).size !== value.appDelivery.length ||
      value.appDelivery.some(
        (app: unknown) =>
          typeof app !== "string" ||
          app === MOTION_PRODUCT ||
          !isProductName(app) ||
          !servicesForDelivery.has(app),
      )
    ) {
      problems.push("appDelivery must list distinct enabled non-Motion products");
    } else if (value.appDelivery.includes(GAME_PRODUCT)) {
      const fixture = value.products.some(
        (entry: unknown) =>
          isObject(entry) &&
          entry.name === GAME_PRODUCT &&
          ((isObject(entry.features) && entry.features[GAME_FIXTURE_FEATURE] === true) ||
            serviceHostname(parseServiceUrl(entry.serviceUrl)) ===
              serviceHostname(new URL(GAME_FIXTURE_ORIGIN))),
      );
      if (fixture || (isObject(value.links) && GAME_FIXTURE_LINK in value.links))
        problems.push("Game appDelivery requires removal of the Game fixture settings");
    }
  }
  const site = gameTestSite(value.gameTestPartition);
  if (
    "gameTestPartition" in value &&
    (typeof value.gameTestPartition !== "string" ||
      !GAME_PARTITION.test(value.gameTestPartition) ||
      !Array.isArray(value.appDelivery) ||
      !value.appDelivery.includes(GAME_PRODUCT) ||
      !value.products.some(
        (entry: unknown) =>
          isObject(entry) &&
          entry.name === GAME_PRODUCT &&
          (site
            ? entry.serviceUrl === site.service
            : entry.serviceUrl === GAME_TEST_SERVICE || entry.serviceUrl === fixedGame),
      ))
  )
    problems.push("gameTestPartition requires isolated fixed Test Game delivery");
  if ("home" in value && !isInAppPath(value.home)) {
    problems.push("home must be an in-app path such as /<product>/<page>");
  }
  const service = serviceAt(value.home, services);
  if (service) {
    problems.push(`home must not lead to the service of ${service}: the registry's home is public`);
  }
  if ("links" in value) {
    problems.push(
      ...checkMap(
        value.links,
        "links",
        LINK_NAME,
        isRegistryLink,
        "an in-app path or an https: URL",
      ),
    );
    for (const [name, link] of isObject(value.links) ? Object.entries(value.links) : []) {
      const target = serviceAt(link, services);
      if (target)
        problems.push(`links.${name} must not lead to the service of ${target}: links are public`);
    }
  }
  if ("sharedSessionCookies" in value) {
    if (!isObject(value.sharedSessionCookies)) {
      problems.push("sharedSessionCookies must be an object");
    } else {
      for (const [product, cookie] of Object.entries(value.sharedSessionCookies)) {
        if (!isProductName(product) || RESERVED_PRODUCT_NAMES.has(product))
          problems.push(
            `sharedSessionCookies key ${JSON.stringify(product)} must be a product name`,
          );
        if (typeof cookie !== "string" || !COOKIE_NAME.test(cookie))
          problems.push(`sharedSessionCookies.${product} must be a cookie name`);
      }
    }
  }
  if ("isolatedSessionCookiePrefixes" in value) {
    problems.push(
      ...checkIsolatedCookies(value.isolatedSessionCookiePrefixes, value.sharedSessionCookies),
    );
  }
  const runtime = readShellRuntimeSettings(value, isInAppPath);
  problems.push(...runtime.problems);
  const telemetryTarget = serviceAt(runtime.settings.telemetry?.sentry?.dsn, services);
  if (telemetryTarget) {
    problems.push(`telemetry.sentry.dsn must not lead to the service of ${telemetryTarget}`);
  }
  return problems;
}

function checkIsolatedCookies(value: unknown, shared: unknown): string[] {
  if (!isObject(value)) return ["isolatedSessionCookiePrefixes must be an object"];
  const problems: string[] = [];
  const prefixes = new Map<string, string>();
  const sharedNames = isObject(shared) ? Object.values(shared) : [];
  for (const [product, prefix] of Object.entries(value)) {
    const at = `isolatedSessionCookiePrefixes.${product}`;
    if (
      !isProductName(product) ||
      RESERVED_PRODUCT_NAMES.has(product) ||
      migration.legacyApiSegments.includes(product)
    )
      problems.push(`${at} requires a product name outside legacy API segments`);
    if (typeof prefix !== "string" || !COOKIE_PREFIX.test(prefix)) {
      problems.push(
        `${at} must be a cookie name prefix starting with an alphanumeric and ending in _ or -`,
      );
      continue;
    }
    if (PR_PREVIEW_COOKIE.startsWith(prefix))
      problems.push(`${at} conflicts with the preview cookie`);
    if (
      (isObject(shared) && Object.hasOwn(shared, product)) ||
      sharedNames.some((name) => typeof name === "string" && name.startsWith(prefix))
    )
      problems.push(`${at} conflicts with sharedSessionCookies`);
    for (const [owner, other] of prefixes) {
      if (prefix.startsWith(other) || other.startsWith(prefix))
        problems.push(`${at} overlaps the cookie prefix of ${owner}`);
    }
    prefixes.set(product, prefix);
  }
  return problems;
}

/** The entry whose service `value` leads to, when `value` is an absolute URL. */
function serviceAt(value: unknown, services: ReadonlyMap<string, string>): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  for (const host of serviceHosts(new URL(value))) {
    const service = services.get(host);
    if (service) return service;
  }
  return undefined;
}

function serviceHostname(url: URL | null | undefined) {
  return url?.hostname.replace(/\.+$/, "");
}

const DEFAULT_PORTS: Readonly<Record<string, string>> = { "http:": "80", "https:": "443" };

/**
 * Where a URL leads, as keys to compare with a product service's: its host name without a
 * trailing dot, and its port. The scheme is left out, so `https://game.internal:3000` leads to
 * the service `http://game.internal:3000`. A URL without a port (its scheme's default) is also
 * keyed as `default`, so `https://motion.internal` leads to the service
 * `http://motion.internal`; and it is keyed by that default port, so it leads to the service
 * `http://motion.internal:443` too.
 */
function serviceHosts(url: URL): string[] {
  const name = serviceHostname(url);
  if (url.port !== "") return [`${name}:${url.port}`];
  const port = DEFAULT_PORTS[url.protocol];
  return port ? [`${name}:default`, `${name}:${port}`] : [`${name}:default`];
}

/** Parses and validates a registry file; throws with every problem when it is invalid. */
export function parseRegistry(text: string): GatewayRegistry {
  const value: unknown = JSON.parse(text);
  const problems = validateRegistry(value);
  if (problems.length > 0) {
    throw new Error(`invalid product registry:\n  ${problems.join("\n  ")}`);
  }
  return value as GatewayRegistry;
}

function checkMap(
  value: unknown,
  at: string,
  key: RegExp,
  valid: (entry: unknown) => boolean,
  expected: string,
): string[] {
  if (!isObject(value)) return [`${at} must be an object`];
  return Object.entries(value).flatMap(([name, entry]) => [
    ...(key.test(name) ? [] : [`${at}: key ${JSON.stringify(name)} must match ${key.source}`]),
    ...(valid(entry) ? [] : [`${at}.${name} must be ${expected}`]),
  ]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoolean(value: unknown): boolean {
  return typeof value === "boolean";
}

function parseServiceUrl(value: unknown): URL | undefined {
  const service = typeof value === "string" ? URL.parse(value) : null;
  if (service?.protocol === "http:" || service?.protocol === "https:") return service;
}
