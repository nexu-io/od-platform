import { expect, it } from "vitest";
import { GAME_FIXTURE_MODULE } from "../../../registry/game-fixture.ts";
import { VISITOR_CONSENT_PATH } from "../../../registry/visitor-consent.ts";
import { gatewayRouteContract, routeIntent } from "./request-routes.ts";

it.each([
  ["/motion/editor/FAKE%20PRIVATE_ID", "GET", false, "motion_web", "shell.document", "motion"],
  ["/Motion/editor/project", "GET", false, "motion_web", null, "motion"],
  ["/motion/projects/draft", "GET", false, "motion_web", null, "motion"],
  ["/motion/editor/file.js.map", "GET", true, "motion_web", null, "motion"],
  ["/game/assets/app.js.map", "GET", true, "motion_web", null, "motion"],
  ["/studios/game/assets/app.js.map", "GET", false, "motion_web", null, "motion"],
  ["/settings/.env", "GET", true, "shell", null, "none"],
  ["/GAME/play", "GET", false, "motion_web", "shell.document", "motion"],
  ["/favicon.svg", "GET", false, "assets", "proxy.legacy", "motion"],
  ["/design-system/foo.svg", "GET", false, "assets", null, "motion"],
  ["/motion/unknown/suffix", "GET", false, "motion_web", null, "motion"],
  ["/settings/account", "GET", false, "shell", "shell.document", "none"],
  ["/models/flux/v1", "GET", false, "motion_web", "shell.document", "motion"],
  ["/models/opendesign%3Aseedream-5.5", "GET", true, "motion_web", "shell.document", "motion"],
  ["/models/fal%3Aprovider%2Fvideo-2.1", "GET", true, "motion_web", "shell.document", "motion"],
  ["/models/hub/fable-5.2", "GET", true, "motion_web", "shell.document", "motion"],
  ["/model-hub/fable-5.2/", "GET", true, "motion_web", "shell.document", "motion"],
  ["/models/gpt-2.6-flare", "GET", false, "motion_web", null, "motion"],
  ["/models/gpt-2.6-flare", "HEAD", true, "motion_web", null, "motion"],
  ["/models/gpt-2.6.js", "GET", true, "motion_web", null, "motion"],
  ["/models//v2.1", "GET", true, "motion_web", null, "motion"],
  ["/models//v1", "GET", false, "motion_web", null, "motion"],
  ["/studios/game//play", "GET", true, "motion_web", null, "motion"],
  ["/studios/game/play", "GET", true, "motion_web", "shell.document", "motion"],
  ["/studios/game/play", "GET", false, "motion_web", "proxy.game", "motion"],
  ["/game/play", "GET", true, "motion_web", "proxy.game", "motion"],
  ["/api/motion/projects/FAKE_PRIVATE_ID", "GET", false, "motion_api", null, "motion"],
  ["/api/unregistered/FAKE_PRIVATE_ID", "GET", false, "product_api", null, "other"],
  ["/__od/motion/FAKE_PRIVATE_ID/entry.js", "GET", false, "assets", null, "motion"],
  ["/assets/app-12345678.js", "GET", false, "assets", null, "none"],
  ["/assets/my-asset-id", "GET", true, "motion_web", "shell.document", "motion"],
  ["/mcp/", "POST", false, "mcp", "proxy.mcp", "motion"],
  ["/healthz", "POST", false, "shell", null, "none"],
  [VISITOR_CONSENT_PATH, "POST", false, "shell", "gateway.visitor_consent", "none"],
  [VISITOR_CONSENT_PATH, "GET", false, "shell", null, "none"],
  [VISITOR_CONSENT_PATH, "HEAD", false, "shell", null, "none"],
  ["/unregistered/FAKE_PRIVATE_ID", "GET", false, "other_unmatched", null, "none"],
] as const)(
  "keeps stable intent for %s",
  (path, method, html, route_namespace, expected_route_id, product) => {
    const result = routeIntent(path, method, html);
    expect(result).toEqual({
      route_contract_version: 1,
      route_namespace,
      expected_route_id,
      product,
    });
    expect(JSON.stringify(result)).not.toContain("FAKE_PRIVATE_ID");
  },
);

it.each([
  ["/motion/explore", "/%6Dotion/explore", "legacy", "motion_web", null],
  ["/editor/project", "/%65ditor/project", "legacy", "motion_web", null],
  ["/assets/my-id", "/%61ssets/my-id", "legacy", "motion_web", null],
  ["/game/play", "/game/play", "native", "motion_web", "proxy.game"],
  ["/GAME/play", "/GAME/play", "native", "motion_web", "shell.document"],
  ["/studios/game/play", "/studios/game/play", "native", "motion_web", "proxy.game"],
  ["/game/app/play", "/game/app/play", "native", "product_web", "shell.document"],
  ["/game/application/play", "/game/application/play", "native", "motion_web", "proxy.game"],
  ["/game/play", "/game/play", "none", "motion_web", null],
] as const)(
  "matches shell document and game routing contract for %s (%s, %s)",
  (path, documentPath, game, route_namespace, expected_route_id) => {
    expect(
      routeIntent(path, "GET", false, documentPath, { motion: game !== "none", game }),
    ).toMatchObject({
      route_namespace,
      expected_route_id,
    });
  },
);

it.each([
  "/motion",
  "/motion/explore",
  "/editor/project",
  "/assets/my-id",
  "/models/seedream-5.5",
  "/motion/studios/game/play",
  "/favicon.svg",
])("keeps namespace without promising a disabled Motion route: %s", (path) => {
  for (const game of ["none", "native"] as const) {
    expect(routeIntent(path, "GET", true, path, { motion: false, game })).toMatchObject({
      route_namespace: path === "/favicon.svg" ? "assets" : "motion_web",
      expected_route_id: null,
      product: "motion",
    });
  }
});

it("keeps the Motion auth namespace outside Game's exact subtree", () => {
  expect(
    routeIntent("/auth/games", "GET", false, "/auth/games", { motion: true, game: "native" }),
  ).toMatchObject({ product: "motion" });
});

it.each(["/auth/game", "/auth/game/me"])("attributes exact Game auth %s", (path) => {
  expect(routeIntent(path, "GET", false, path, { motion: true, game: "native" })).toMatchObject({
    product: "game",
    expected_route_id: "proxy.game_auth",
  });
});
it.each([true, false])(
  "only expects the fixture module when its Test source is enabled (%s)",
  (gameFixture) => {
    expect(
      routeIntent(GAME_FIXTURE_MODULE, "GET", false, GAME_FIXTURE_MODULE, {
        motion: true,
        game: "native",
        gameFixture,
      }),
    ).toMatchObject({
      product: gameFixture ? "game" : "none",
      expected_route_id: gameFixture ? "gateway.game_fixture" : null,
    });
  },
);

it("expects a shell document for configured product file routes, not missing assets", () => {
  const contract = gatewayRouteContract(new Map([["design", "http://design.example"]]));
  const path = "/design/projects/project/files/index.html";
  expect(routeIntent(path, "GET", true, path, contract)).toMatchObject({
    expected_route_id: "shell.document",
    route_namespace: "product_web",
    product: "other",
  });
  expect(routeIntent(path, "HEAD", true, path, contract).expected_route_id).toBeNull();
  expect(routeIntent(path, "GET", false, path, contract).expected_route_id).toBeNull();
  expect(
    routeIntent(path + ".map", "GET", true, path + ".map", contract).expected_route_id,
  ).toBeNull();
});

it("preserves the bounded Motion route contract when Motion is enabled", () => {
  const contract = gatewayRouteContract(new Map([["motion", "http://motion.example"]]));
  for (const path of ["/motion/projects/draft", "/motion/unknown/suffix", "/motion/missing.js"]) {
    expect(routeIntent(path, "GET", true, path, contract).expected_route_id).toBeNull();
  }
  expect(
    routeIntent("/motion/editor/project", "GET", true, "/motion/editor/project", contract)
      .expected_route_id,
  ).toBe("shell.document");
});

it.each([
  ["/game", "GET", true, "product_web", "shell.document"],
  ["/studios/game", "HEAD", true, "product_web", "shell.document"],
  ["/studios/game/shorts", "GET", true, "motion_web", "shell.document"],
  ["/studios/game/app/editor/id", "GET", true, "product_web", "shell.document"],
  ["/studios/game/editor/id", "HEAD", false, "motion_web", "proxy.game"],
  ["/game/app/editor/id", "HEAD", false, "product_web", "shell.document"],
  ["/studios/game/missing.js", "GET", true, "motion_web", null],
  ["/studios/game", "POST", true, "product_web", null],
] as const)(
  "classifies the selected Game route for %s %s HTML=%s",
  (path, method, html, route_namespace, expected_route_id) => {
    expect(
      routeIntent(path, method, html, path, {
        motion: true,
        game: "native",
        enabledProducts: ["motion", "game"],
      }),
    ).toMatchObject({ route_namespace, expected_route_id });
  },
);
