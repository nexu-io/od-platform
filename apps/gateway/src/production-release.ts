import { targets } from "./rehearsal.ts";
import lane from "../../../registry/ogsd-game.json" with { type: "json" };
import { createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  GAME_FIXTURE_FEATURE,
  GAME_FIXTURE_LINK,
  GAME_FIXTURE_ORIGIN,
} from "../../../registry/game-fixture.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { isRecord, isReleaseVersion, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import {
  imageRollout,
  productionApp,
  productionWeights,
} from "../../../registry/production-release.ts";
import { STAGING_GAME_SERVICE, STAGING_MOTION_SERVICE } from "../../../registry/staging-release.ts";
import type { GatewayOptions } from "./app.ts";
import { fixedGame } from "./game-mount.ts";
import { readMotionRelease } from "./motion-metadata.ts";
import type { GatewayRegistry } from "./registry.ts";
import type { CurrentPointer } from "./pointers/model.ts";

export function productionRegistry(registry: GatewayRegistry) {
  const apps = [
    ...(registry.motionDelivery ? [MOTION_PRODUCT] : []),
    ...(registry.appDelivery ?? []),
  ];
  if (
    !apps.length ||
    registry.gameTestPartition !== undefined ||
    registry.motionTestPartition !== undefined ||
    registry.links?.[GAME_FIXTURE_LINK] !== undefined ||
    registry.appDelivery?.some((name) => name !== GAME_PRODUCT) ||
    registry.products.some(
      ({ name, features, serviceUrl }) =>
        features?.[GAME_FIXTURE_FEATURE] ||
        (serviceUrl &&
          (!apps.includes(name) ||
            [
              targets.sm.service,
              targets.sm.motion,
              lane.service,
              lane.motion,
              fixedGame,
              GAME_FIXTURE_ORIGIN,
              STAGING_GAME_SERVICE,
              STAGING_MOTION_SERVICE,
            ].includes(new URL(serviceUrl).origin))),
    ) ||
    apps.some(
      (app) => !registry.products.some(({ name, serviceUrl }) => name === app && serviceUrl),
    )
  )
    throw new Error("Invalid production product registry");
  return apps;
}

export function productionDelivery(options: GatewayOptions) {
  if (!options.productionKeys) return;
  if (
    options.deployment !== "prod" ||
    !options.appArchive ||
    !options.shellDir ||
    options.appStore ||
    options.motionStore ||
    options.testSessionObservation ||
    options.trafficDrillController ||
    options.gameSigning ||
    options.designTest ||
    options.prPreview ||
    options.prFrontendPreview ||
    !options.releaseId
  )
    throw new Error("Invalid production delivery settings");
  imageRollout(options.releaseId);
  return productionRegistry(options.registry);
}

export function productionKey(app: string) {
  return readFile(`/var/run/od-production/${productionApp(app)}.pub`, "utf8");
}

function verificationKeys(pem: string) {
  const blocks = pem.trim().split(/(?=-----BEGIN PUBLIC KEY-----)/u);
  return blocks.map((block) => {
    const text = block.trim();
    if (
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/u.test(
        text,
      )
    )
      throw new Error("Expected production SPKI public keys");
    const publicKey = createPublicKey(text);
    if (publicKey.asymmetricKeyType !== "ed25519")
      throw new Error("Expected Ed25519 production public keys");
    return publicKey;
  });
}

export async function signedRelease(value: unknown, app: string, key = productionKey) {
  if (
    !isRecord(value) ||
    !isRecord(value.release) ||
    value.release.environment !== "prod" ||
    !isReleaseVersion(value.release.hostFingerprint) ||
    typeof value.signature !== "string" ||
    !/^[A-Za-z0-9+/]{86}==$/.test(value.signature)
  )
    throw new Error("Expected signed production metadata");
  const release = readMotionRelease(value.release, productionApp(app));
  if (
    ["Game (Test fixture)", "Synthetic staging Game", "Test-only Game pointer fixture"].includes(
      release.manifest.title ?? "",
    )
  )
    throw new Error("Fixture graph cannot be published to production");
  const publicKeys = verificationKeys(await key(app));
  const message = Buffer.from(`od-platform:prod:${app}:${release.version}`);
  const signature = Buffer.from(value.signature, "base64");
  if (
    signature.toString("base64") !== value.signature ||
    !publicKeys.some((publicKey) => verify(null, message, publicKey, signature))
  )
    throw new Error("Invalid production release signature");
  return release;
}

export function productionTarget(pointer: CurrentPointer, image: string) {
  const { gameHost, motionHost, hostFingerprint, rolloutId } = pointer;
  const binding = gameHost ?? motionHost;
  const requested = imageRollout(image);
  const next = binding?.rolloutId === requested ? binding : undefined;
  if (
    !pointer.generation ||
    !pointer.approval ||
    (gameHost && pointer.app !== GAME_PRODUCT) ||
    (motionHost && pointer.app !== MOTION_PRODUCT) ||
    (binding &&
      (pointer.environment !== "prod" ||
        !hostFingerprint.includes(binding.fingerprint) ||
        binding.rolloutId === rolloutId ||
        !rolloutId ||
        !/^prod-sha256-[0-9a-f]{64}$/.test(rolloutId))) ||
    !(hostFingerprint.length === 1 || (binding && hostFingerprint.length === 2)) ||
    (!next && rolloutId !== requested) ||
    !productionWeights.includes(pointer.weight) ||
    (binding && pointer.weight !== 100) ||
    pointer.rules.length ||
    !isReleaseVersion(pointer.stable) ||
    pointer.stable !== pointer.emergencyFallback ||
    !isReleaseVersion(pointer.candidate) ||
    pointer.candidate === pointer.stable
  )
    throw new Error("Invalid production release pointer");
  const stable = next?.stable ?? pointer.stable;
  const candidate = next?.candidate ?? pointer.candidate;
  return {
    fingerprint:
      next?.fingerprint ??
      hostFingerprint.find((fp) => fp !== binding?.fingerprint) ??
      hostFingerprint[0]!,
    stable,
    candidate,
    version: pointer.kill || pointer.weight < 100 ? stable : candidate,
  };
}
