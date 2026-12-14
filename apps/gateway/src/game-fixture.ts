import { readFile } from "node:fs/promises";
import { productApiPrefix, productBasePath } from "@opendesignai/contracts";
import { GAME_APP_ALIAS } from "../../../registry/game-routing.ts";
import manifest from "../../../registry/game-fixture.json" with { type: "json" };
import {
  GAME_FIXTURE_FEATURE,
  GAME_FIXTURE_LINK,
  GAME_FIXTURE_ORIGIN,
} from "../../../registry/game-fixture.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { setAssetHeaders } from "./asset-headers.ts";
import type { GatewayRegistry } from "./registry.ts";

export function gameFixtureEnabled(registry: GatewayRegistry, deployment: string | undefined) {
  const marker = registry.links?.[GAME_FIXTURE_LINK];
  return (
    (deployment === "test" || deployment === "staging") &&
    (marker === GAME_APP_ALIAS || marker === productBasePath(manifest.name))
  );
}

export function gameFixtureRegistry(registry: GatewayRegistry): GatewayRegistry {
  if (
    registry.products.some(({ name }) => name === manifest.name) ||
    !registry.products.some(({ name, serviceUrl }) => name === MOTION_PRODUCT && serviceUrl)
  )
    throw new Error("The Game Test fixture requires Motion and cannot replace a registered Game");
  return {
    ...registry,
    home: productBasePath(manifest.name),
    links: { ...registry.links, [GAME_FIXTURE_LINK]: productBasePath(manifest.name) },
    products: [
      ...registry.products,
      {
        name: manifest.name,
        serviceUrl: GAME_FIXTURE_ORIGIN,
        features: { [GAME_FIXTURE_FEATURE]: true },
      },
    ],
  };
}

export async function gameFixtureModule() {
  const file = new URL(
    import.meta.url.endsWith("/src/game-fixture.ts")
      ? "../../../fixtures/game-test/app.mjs"
      : "./game-fixture-app.mjs",
    import.meta.url,
  );
  const response = new Response(await readFile(file, "utf8"));
  setAssetHeaders(response.headers, "text/javascript; charset=utf-8", "no-store");
  return response;
}

export function gameFixtureResponse(request: Request) {
  const path = new URL(request.url).pathname;
  const ok =
    ["GET", "HEAD"].includes(request.method) &&
    path === `${productApiPrefix(manifest.name)}/healthz`;
  return Response.json(ok ? { ok: true, fixture: true } : { error: "fixture_not_implemented" }, {
    status: ok ? 200 : 404,
    headers: { "Cache-Control": "no-store" },
  });
}
