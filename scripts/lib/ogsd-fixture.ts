import { join } from "node:path";
import { artifact, body, documentHost } from "./motion-release-fixture.ts";
import { ogsdOrigin } from "../../registry/ogsd-game.ts";
import { motionMount } from "../../registry/shell-mount.ts";
import type { GatewayOptions } from "../../apps/gateway/src/app.ts";
import { laneGame } from "../../apps/gateway/src/ogsd.ts";
import { initialPointer } from "../../apps/gateway/src/pointers/model.ts";
import { parseRegistry } from "../../apps/gateway/src/registry.ts";

const mount = {
  ...motionMount,
  exitOrigin: ogsdOrigin,
  gameService: laneGame.service,
  ogsdGame: true,
};
const registry = parseRegistry(
  JSON.stringify({
    products: [
      { name: "motion", serviceUrl: laneGame.motion },
      { name: "game", serviceUrl: laneGame.service },
    ],
    sharedSessionCookies: { motion: "omm_session" },
    appDelivery: ["game"],
    gameTestPartition: laneGame.partition,
  }),
);
export const initial = initialPointer({ app: "game", environment: "test" });
export const laneOptions = {
  deployment: "test",
  registry,
  mount,
  shellDir: "unused",
  appStore: "unused",
  shellHeaders: {
    gameStorageOrigin: laneGame.storage,
    reportShellCsp: true,
    preconnectOrigins: [],
    originAgentCluster: false,
  },
  appPointers: new Map([["game", async () => initial]]),
  responseHeaderHosts: new Set([new URL(ogsdOrigin).host]),
} satisfies GatewayOptions;

export async function laneShell(root: string) {
  const shellDir = join(root, "shell");
  const fingerprint = await documentHost(shellDir);
  const { version } = await artifact(join(root, "game", "releases"), {
    ...body,
    manifest: { ...body.manifest, name: "game" },
  });
  return { shellDir, fingerprint, version };
}
