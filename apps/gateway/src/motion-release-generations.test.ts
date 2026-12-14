import { generateKeyPairSync } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import session from "../../../registry/game-session.json" with { type: "json" };
import mount from "../../../registry/game-mount.json" with { type: "json" };
import { MOTION_RELEASES_PATH } from "../../../registry/motion-delivery.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createGateway } from "./app.ts";
import { digest } from "./motion-metadata.ts";
import { readState } from "./pointers/model.ts";
import { FilePointerStore } from "./pointers/file.ts";
import {
  registry,
  payload,
  body,
  artifact,
  documentHost,
  fileCurrentReader,
} from "../../../scripts/lib/motion-release-fixture.ts";

it("binds independent App generations across two gateways and retains both Game graphs", async () => {
  using temp = tempDirectory("od-multi-app-release-");
  const shellDir = join(temp.path, "shell");
  const motionStore = join(temp.path, "motion");
  const appStore = join(temp.path, "apps");
  const gameStore = join(appStore, "game");
  const fingerprint = await documentHost(shellDir);
  const motion = await artifact(join(motionStore, "releases"), body);
  const gameBody = { ...body, manifest: { ...body.manifest, name: "game" } };
  const a = await artifact(join(gameStore, "releases"), gameBody);
  const nextPayload = payload + "\nexport const version = 2;";
  const b = await artifact(
    join(gameStore, "releases"),
    {
      ...gameBody,
      source: "b".repeat(40),
      files: { ...gameBody.files, "App.js": digest(nextPayload) },
    },
    nextPayload,
  );
  const motionWriter = new FilePointerStore(motionStore, { environment: "test", app: "motion" });
  const gameWriter = new FilePointerStore(gameStore, { environment: "test", app: "game" });
  const change = {
    actor: "test",
    reason: "fixture release",
    at: new Date().toISOString(),
    source: "release" as const,
  };
  const state = {
    ...readState(await gameWriter.read()),
    stable: b.version,
    emergencyFallback: a.version,
    hostFingerprint: [fingerprint],
    approval: "test",
  };
  await motionWriter.compareAndSwap(
    0,
    { ...state, stable: motion.version, emergencyFallback: "b4" },
    change,
  );
  await gameWriter.compareAndSwap(0, state, change);
  const gateway = (
    motionPointer = fileCurrentReader(motionWriter),
    mounted = false,
    signingPath?: string,
  ) =>
    createGateway({
      deployment: "test",
      ...(signingPath && {
        gameSigning: {
          path: signingPath,
          kid: "unit-test",
          start: "1800000000",
          end: "1800003600",
        },
      }),
      registry: {
        ...registry,
        products: [
          ...(mounted
            ? [{ name: "motion", serviceUrl: session.motionService }]
            : registry.products),
          { name: "game", serviceUrl: mounted ? mount.serviceUrl : "http://game.example" },
        ],
        appDelivery: ["game"],
        ...(mounted && {
          gameTestPartition: "game-mount-1214",
          sharedSessionCookies: { motion: "om_session" },
        }),
      },
      shellDir,
      motionStore,
      motionPointer,
      appStore,
      appPointers: new Map([["game", fileCurrentReader(gameWriter)]]),
    });
  const replicas = [gateway(), gateway()];
  const verify = async (generation: number, version: string) => {
    await Promise.all(
      replicas.map(async (replica) => {
        const response = await replica.request("/game/app/");
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html.match(/type="importmap"/g)).toHaveLength(1);
        expect(html).toContain('/route.css">');
        expect(html).toContain(`"@od/game":"/__od/releases/game/${version}/App.js"`);
        expect(html).toContain(`"@od/motion":"${MOTION_RELEASES_PATH}${motion.version}/App.js"`);
        for (const [name, expected, expectedVersion] of [
          ["game", generation, version],
          ["motion", 1, motion.version],
        ] as const) {
          const config = new RegExp(`id="od-${name}-release">([^<]+)</script>`).exec(html)?.[1];
          expect(JSON.parse(config ?? "null")).toMatchObject({
            generation: expected,
            version: expectedVersion,
          });
        }
      }),
    );
  };
  await verify(1, b.version);
  const fixed = gateway(undefined, true);
  const testKey = join(temp.path, "unit-test.pem");
  await writeFile(
    testKey,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  const signed = gateway(undefined, true, testKey);
  const navigation = { headers: { accept: "text/html" } };
  const marker = `<meta name="${mount.previewMeta}" content="${mount.previewOrigin}">`;
  for (const path of [
    "/studios/game/play/catch-goose-3d",
    "/studios/game",
    "/game/app",
    "/?page=game&game=catch-goose-3d",
  ]) {
    expect(await (await fixed.request(path, navigation)).text()).toContain(marker);
    const response = await signed.request(path, navigation);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(marker);
    expect(await (await replicas[0]!.request(path, navigation)).text()).not.toContain(marker);
  }
  for (const path of [
    "/motion/explore",
    "/studios/game/shorts",
    "/studios/game/arcade",
    "/studios/game/text-to-video",
    "/game/app/other",
  ]) {
    expect(await (await fixed.request(path, navigation)).text()).not.toContain(marker);
  }
  const rollbackStarted = performance.now();
  await gameWriter.compareAndSwap(1, { ...state, stable: a.version }, change);
  await vi.waitFor(() => verify(2, a.version), { timeout: 5000, interval: 50 });
  const rollbackMs = performance.now() - rollbackStarted;
  await gameWriter.compareAndSwap(2, state, change);
  await vi.waitFor(() => verify(3, b.version), { timeout: 5000, interval: 50 });
  const started = performance.now();
  await gameWriter.compareAndSwap(3, { ...state, kill: true }, { ...change, source: "guard" });
  await vi.waitFor(() => verify(4, a.version), { timeout: 5000, interval: 50 });
  const killMs = performance.now() - started;
  expect(killMs).toBeLessThan(5_000);
  console.log(
    JSON.stringify({
      fixture: "local-dual-gateway",
      rollbackMs,
      killMs,
      motionVersion: motion.version,
      gameN: b.version,
      gamePrevious: a.version,
    }),
  );
  expect((await motionWriter.read()).generation).toBe(1);
  for (const replica of replicas) {
    const response = await replica.request(`/__od/releases/game/${b.version}/App.js`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(nextPayload);
    expect((await replica.request(`/__od/releases/game/${motion.version}/App.js`)).status).toBe(
      404,
    );
  }
  const unavailableMotion = gateway(async () => {
    throw new Error("Motion pointer unavailable");
  });
  const gameDocument = await unavailableMotion.request("/game/app/");
  expect(gameDocument.status).toBe(200);
  const gameHtml = await gameDocument.text();
  expect(gameHtml).toContain(`"@od/game":"/__od/releases/game/${a.version}/App.js"`);
  expect(gameHtml).toContain('id="od-motion-release">null</script>');
  expect(gameHtml).not.toContain('"@od/motion"');
  expect((await unavailableMotion.request("/motion/explore")).status).toBe(503);
}, 20_000);
