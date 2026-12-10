import { expect, it } from "vitest";
import { routeIntent } from "./request-routes.ts";

it.each([
  ["/motion/editor/FAKE%20PRIVATE_ID", "GET", false, "motion_web", "shell.document", "motion"],
  ["/Motion/editor/project", "GET", false, "motion_web", null, "motion"],
  ["/motion/projects/draft", "GET", false, "motion_web", null, "motion"],
  ["/motion/editor/file.js.map", "GET", true, "motion_web", null, "motion"],
  ["/settings/.env", "GET", true, "shell", null, "none"],
  ["/GAME/play", "GET", false, "motion_web", "shell.document", "motion"],
  ["/favicon.svg", "GET", false, "assets", "proxy.legacy", "motion"],
  ["/design-system/foo.svg", "GET", false, "assets", null, "motion"],
  ["/motion/unknown/suffix", "GET", false, "motion_web", null, "motion"],
  ["/settings/account", "GET", false, "shell", "shell.document", "none"],
  ["/models/flux/v1", "GET", false, "motion_web", "shell.document", "motion"],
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
  ["/game/play", "/game/play", "native", "product_web", "shell.document"],
  ["/GAME/play", "/GAME/play", "native", "product_web", null],
  ["/studios/game/play", "/studios/game/play", "native", "product_web", "shell.document"],
  ["/game/play", "/game/play", "none", "motion_web", null],
] as const)(
  "matches shell document and game routing contract for %s (%s, %s)",
  (path, documentPath, game, route_namespace, expected_route_id) => {
    expect(routeIntent(path, "GET", false, documentPath, game)).toMatchObject({
      route_namespace,
      expected_route_id,
    });
  },
);
