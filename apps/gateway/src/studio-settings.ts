import { isRecord } from "../../../registry/motion-delivery.ts";
import { productionOrigin } from "../../../registry/production-site.ts";
import {
  studioOrigin,
  studioApps,
  studioSettings,
  studioTestOrigin,
  studioLegacyTestOrigin,
  studioTestGateway,
} from "../../../registry/studio.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { sameSiteRouter } from "./studio-passthrough.ts";
import { isDnsHostname, proxyRanges } from "./network-settings.ts";

const studioGatewayHost = "studio-origin.open-design.ai";

export function readStudioSite(
  test: boolean,
  value: string | undefined,
  testHost: string | undefined,
  dedicated: boolean,
) {
  if (value === undefined || value === "0") return;
  const invalid = new Error("Invalid OD_STUDIO_SITE");
  let config: unknown;
  try {
    config = JSON.parse(value);
  } catch {
    throw invalid;
  }
  if (!isRecord(config)) throw invalid;
  const { origin, publicOrigin, proxyChain, callbacks = {} } = config;
  if (
    typeof publicOrigin !== "string" ||
    (test ? !studioTestOrigin(publicOrigin) : publicOrigin !== studioOrigin)
  )
    throw invalid;
  if (
    typeof origin !== "string" ||
    !/^https:\/\/[a-z0-9.-]+$/u.test(origin) ||
    URL.parse(origin)?.origin !== origin ||
    !isDnsHostname(new URL(origin).hostname) ||
    (!dedicated && origin === "https://" + studioGatewayHost) ||
    [productionOrigin, studioOrigin, overlay.origin, studioLegacyTestOrigin, publicOrigin].includes(
      origin,
    ) ||
    (test && (origin !== studioTestGateway || publicOrigin === "https://" + testHost)) ||
    (!test && (origin.endsWith(".powerformer.net") || origin.endsWith(".pages.dev"))) ||
    typeof proxyChain !== "string" ||
    !isRecord(callbacks) ||
    Object.keys(config).some(
      (key) => !["origin", "publicOrigin", "proxyChain", "callbacks"].includes(key),
    ) ||
    Object.keys(callbacks).some((key) => !studioApps.some((app) => app === key))
  )
    throw invalid;
  const chain = proxyChain.split(";");
  if (chain.length > 8) throw invalid;
  const redirects = new Map<string, string>();
  for (const app of studioApps) {
    const callback = callbacks[app];
    if (callback === undefined) continue;
    const prefix = publicOrigin + studioSettings(app, publicOrigin).services.auth + "/callback";
    if (
      typeof callback !== "string" ||
      !callback.startsWith(prefix) ||
      !/^(?:\/[\w-]+)?$/u.test(callback.slice(prefix.length))
    )
      throw invalid;
    redirects.set(app, callback);
  }
  return {
    publicOrigin,
    host: new URL(origin).host,
    proxyChain,
    trusted: chain.map((ranges) => proxyRanges("OD_STUDIO_SITE", ranges)),
    redirects,
  };
}

export function productionStudioRouter(
  studio: ReturnType<typeof readStudioSite>,
  chain: string | undefined,
  key: string | undefined,
) {
  if (
    studio?.host !== studioGatewayHost ||
    studio.publicOrigin !== studioOrigin ||
    studio.redirects.size ||
    studio.trusted.length !== 2 ||
    studio.proxyChain !== chain
  )
    throw new Error("Invalid production Studio gateway settings");
  const router = sameSiteRouter(key, studio.publicOrigin);
  if (!router) throw new Error("Missing OD_STUDIO_SAME_SITE_SIGNING_KEY");
  return router;
}
