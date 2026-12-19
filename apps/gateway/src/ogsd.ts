import { targets, testServices, type TestTarget } from "./rehearsal.ts";
import { studioLegacyTestOrigin, studioTestOrigin } from "../../../registry/studio.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { productionGameShell } from "../../../registry/production-site.ts";
import { ogsdOrigin, ogsdBase, ogsdApi, gameSubscription } from "../../../registry/ogsd-game.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import type { GatewayOptions } from "./app.ts";
import type { GatewayRegistry, PublishedRegistry } from "./registry.ts";
import laneGame from "../../../registry/ogsd-game.json" with { type: "json" };
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";

export { laneGame };

export function activeOptions(options: GatewayOptions): GatewayOptions {
  const { registry, mount } = options;
  if (
    mount?.ogsdGame ||
    mount?.exitOrigin !== ogsdOrigin ||
    mount.gameService !== laneGame.service ||
    options.deployment !== "test" ||
    registry.gameTestPartition !== laneGame.partition ||
    registry.appDelivery?.length !== 1 ||
    registry.appDelivery[0] !== GAME_PRODUCT ||
    !registry.products.some((p) => p.name === GAME_PRODUCT && p.serviceUrl === laneGame.service)
  )
    return options;
  const active = {
    ...registry,
    products: registry.products.filter((p) => p.name !== GAME_PRODUCT),
  };
  delete active.gameTestPartition;
  delete active.appDelivery;
  return { ...options, registry: active };
}

export function gameTestSite(partition: unknown) {
  return [laneGame, overlay, targets.sm].find((site) => site.partition === partition);
}

export function matchesSiteRegistry(registry: GatewayRegistry, site: typeof laneGame) {
  const { products, appDelivery, services, sharedSessionCookies } = registry;
  return (
    (site.partition === laneGame.partition ||
      (!!services &&
        !registry.isolatedSessionCookiePrefixes &&
        !registry.gameCatalogueOwner &&
        Object.keys(sharedSessionCookies ?? {}).length === 1)) &&
    products.length === 2 &&
    products.some((p) => p.name === GAME_PRODUCT && p.serviceUrl === site.service) &&
    products.some((p) => p.name === MOTION_PRODUCT && p.serviceUrl === site.motion) &&
    registry.gameTestPartition === site.partition &&
    !registry.motionDelivery &&
    registry.motionTestPartition === undefined &&
    appDelivery?.length === 1 &&
    appDelivery[0] === GAME_PRODUCT &&
    sharedSessionCookies?.motion === "omm_session" &&
    (!services || (services.product === "/motion-api" && services.auth === "/auth"))
  );
}

export function matchesRehearsalRegistry(registry: GatewayRegistry, name: TestTarget = "cover") {
  const target = testServices(name);
  const { motionDelivery, motionTestPartition, ...shared } = registry;
  return (
    motionDelivery === "import-map" &&
    motionTestPartition === target.motionPartition &&
    matchesSiteRegistry(shared, target)
  );
}

export function testMotionOrigin(options: GatewayOptions) {
  const origin = options.mount?.exitOrigin;
  if (options.studioOrigin)
    return !!options.mount?.studio && origin === options.studioOrigin && studioTestOrigin(origin);
  return origin === testServices(options.testTarget).origin;
}

export function checkLane(options: GatewayOptions, services: Map<string, string | undefined>) {
  const { mount, registry, shellHeaders } = options;
  if (
    registry.gameTestPartition === targets.sm.partition ||
    ((services.get(MOTION_PRODUCT) === targets.sm.motion ||
      services.get(GAME_PRODUCT) === targets.sm.service) &&
      !(
        options.deployment === "test" &&
        options.testTarget === "sm" &&
        (options.productionGame || (mount?.production && testMotionOrigin(options)))
      ))
  )
    throw new Error("Invalid Test rehearsal services");
  if (!mount?.ogsdGame) {
    if (
      registry.gameTestPartition === overlay.partition ||
      (services.get(MOTION_PRODUCT) === overlay.motion &&
        !(options.deployment === "test" && mount?.production && testMotionOrigin(options))) ||
      registry.gameTestPartition === laneGame.partition ||
      services.get(GAME_PRODUCT) === laneGame.service
    )
      throw new Error("OGSD Game mount disabled");
    return;
  }
  const site = mount.testOverlay ? overlay : laneGame;
  if (
    mount.testOverlay &&
    (options.prFrontendPreview ||
      options.prPreview ||
      !options.ogsdTrusted ||
      options.ogsdTrusted.ingress ||
      shellHeaders?.preconnectOrigins.length !== 1 ||
      shellHeaders.preconnectOrigins[0] !== overlay.motionPreview)
  )
    throw new Error("Invalid shared Test dependencies");
  if (
    options.deployment !== "test" ||
    options.gameSigning ||
    options.localRouting ||
    mount.exitOrigin !== (mount.testOverlay ? overlay.origin : ogsdOrigin) ||
    mount.gameService !== site.service ||
    !matchesSiteRegistry(registry, site) ||
    shellHeaders?.gameModelOrigin ||
    shellHeaders?.gameStorageOrigin !== site.storage
  )
    throw new Error(
      mount.testOverlay
        ? "Invalid shared Test configuration"
        : "Invalid OGSD Game Test configuration",
    );
  return true;
}

export function separateGame(
  registry: PublishedRegistry,
  { shellAssetPrefix, testOverlay }: { shellAssetPrefix: string; testOverlay?: boolean },
): PublishedRegistry {
  const products = registry.products.filter(({ name }) => name === GAME_PRODUCT);
  registry.products = registry.products.filter(({ name }) => name !== GAME_PRODUCT);
  return {
    products,
    shellAssetPrefix,
    ogsdGame: true,
    ...(testOverlay && { testOverlay }),
    home: ogsdBase,
    ...(registry.defaultLocale && { defaultLocale: registry.defaultLocale }),
    services: { product: ogsdApi, auth: "/auth" },
    links: { pricing: gameSubscription, billingConsole: gameSubscription },
  };
}

export function productionGameRegistry(
  registry: PublishedRegistry,
  mode: GatewayOptions["productionGame"],
  {
    deployment,
    testTarget,
    studioOrigin,
  }: Pick<GatewayOptions, "deployment" | "testTarget" | "studioOrigin"> = {},
) {
  if (!mode) return registry;
  const exitOrigin = testTarget && testServices(testTarget).origin;
  const legacyTest =
    deployment === "test" &&
    testTarget === "sm" &&
    studioOrigin === undefined &&
    exitOrigin === studioLegacyTestOrigin;
  return {
    ...separateGame(registry, {
      shellAssetPrefix: productionGameShell,
      testOverlay: deployment === "test",
    }),
    ...(exitOrigin && { exitOrigin }),
    ...(legacyTest && { studioLegacyTest: true as const }),
    pairedGame: mode === "paired",
  };
}
