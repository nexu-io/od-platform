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

export function matchesLaneRegistry(registry: GatewayRegistry) {
  const { products, appDelivery, services, sharedSessionCookies } = registry;
  return (
    products.length === 2 &&
    products.some((p) => p.name === GAME_PRODUCT && p.serviceUrl === laneGame.service) &&
    products.some((p) => p.name === MOTION_PRODUCT && p.serviceUrl === laneGame.motion) &&
    registry.gameTestPartition === laneGame.partition &&
    !registry.motionDelivery &&
    appDelivery?.length === 1 &&
    appDelivery[0] === GAME_PRODUCT &&
    sharedSessionCookies?.motion === "omm_session" &&
    (!services || (services.product === "/motion-api" && services.auth === "/auth"))
  );
}

export function checkLane(options: GatewayOptions, services: Map<string, string | undefined>) {
  const { mount, registry, shellHeaders } = options;
  if (!mount?.ogsdGame) {
    if (
      registry.gameTestPartition === laneGame.partition ||
      services.get(GAME_PRODUCT) === laneGame.service
    )
      throw new Error("OGSD Game mount disabled");
    return;
  }
  if (
    options.deployment !== "test" ||
    options.gameSigning ||
    options.localRouting ||
    mount.exitOrigin !== ogsdOrigin ||
    mount.gameService !== laneGame.service ||
    !matchesLaneRegistry(registry) ||
    shellHeaders?.gameModelOrigin ||
    shellHeaders?.gameStorageOrigin !== laneGame.storage
  )
    throw new Error("Invalid OGSD Game Test configuration");
  return true;
}

export function separateGame(
  registry: PublishedRegistry,
  shellAssetPrefix: string,
): PublishedRegistry {
  const products = registry.products.filter(({ name }) => name === GAME_PRODUCT);
  registry.products = registry.products.filter(({ name }) => name !== GAME_PRODUCT);
  return {
    products,
    shellAssetPrefix,
    ogsdGame: true,
    home: ogsdBase,
    ...(registry.defaultLocale && { defaultLocale: registry.defaultLocale }),
    services: { product: ogsdApi, auth: "/auth" },
    links: { pricing: gameSubscription, billingConsole: gameSubscription },
  };
}

export function productionGameRegistry(
  registry: PublishedRegistry,
  mode: GatewayOptions["productionGame"],
) {
  if (!mode) return registry;
  return { ...separateGame(registry, productionGameShell), pairedGame: mode === "paired" };
}
