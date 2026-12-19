import testConfig from "./studio-test.json" with { type: "json" };
import { MOTION_PRODUCT } from "./motion-delivery.ts";
import { GAME_PRODUCT } from "./game-routing.ts";
import { motionMount } from "./shell-mount.ts";
import { gameSubscription, ogsdBase } from "./ogsd-game.ts";

export const studioOrigin = "https://open-design.ai";
export const studioLegacyTestOrigin = testConfig.legacy;
export const studioTestGateway = testConfig.gateway;
export function studioTestOrigin(value: unknown) {
  return typeof value === "string" && testConfig.publicOrigins.includes(value);
}

export const studioRoot = "/studio";
export const studioApi = studioRoot + "/_api";
export const studioAssets = "/studio-assets";
export const studioApps = [MOTION_PRODUCT, GAME_PRODUCT] as const;
export type StudioApp = (typeof studioApps)[number];

export function within(path: string, base: string) {
  return path === base || path.startsWith(base + "/");
}

export function studioSettings(app: StudioApp, publicOrigin: string = studioOrigin) {
  const mountBase = studioRoot + "/" + app;
  const serviceBase = studioApi + "/" + app;
  return {
    studio: app,
    mountBase,
    home: mountBase + "/",
    exitOrigin: publicOrigin,
    ...(studioTestOrigin(publicOrigin) && { testOverlay: true as const }),
    serviceBase,
    servicePrefix: serviceBase,
    shellAssetPrefix: studioAssets + "/" + app,
    services: {
      product: app === MOTION_PRODUCT ? serviceBase + motionMount.mountBase + "-api" : serviceBase,
      auth: serviceBase + "/auth",
    },
  };
}

export const studioMotion = studioSettings("motion");
export const studioGame = studioSettings("game");

export function reservedMountPath(suffix: string) {
  return /^\/_(?:svc|shell|api)(?:\/|$)/iu.test(suffix);
}

export function studioLinks(links?: Record<string, string>, app: StudioApp = MOTION_PRODUCT) {
  return Object.fromEntries(
    Object.entries({
      ...links,
      pricing: gameSubscription,
      billingConsole: gameSubscription,
    }).map(([key, href]) => [key, studioHref(href, app)]),
  );
}

export function studioHref(href: string, owner: StudioApp = MOTION_PRODUCT) {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const url = new URL(href, "https://studio.invalid");
  const path = url.pathname;
  if (url.origin !== "https://studio.invalid" || within(path, studioAssets)) return href;
  if (within(path, ogsdBase)) url.pathname = studioGame.mountBase + path.slice(ogsdBase.length);
  else if (
    owner === MOTION_PRODUCT &&
    /^\/(?:editor|create|cinema|sound|audio|scenarios|skills|brand-kit|templates|model-hub|models|mcp-setup)(?:\/|$)/u.test(
      path,
    )
  )
    url.pathname = studioMotion.mountBase + path;
  else if (!within(path, studioRoot)) url.pathname = studioRoot + path;
  if ([studioRoot, studioGame.mountBase, studioMotion.mountBase].includes(url.pathname))
    url.pathname += "/";
  return url.pathname + url.search + url.hash;
}

export const studioLogoutPath = "/current/logout";
export const expectedAccount = "x-expected-app-user-id";
