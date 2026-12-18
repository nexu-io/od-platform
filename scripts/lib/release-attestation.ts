import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import testApps from "../../registry/test-app-builds.json" with { type: "json" };
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { MOTION_PRODUCT, TEST_MOTION_PARTITION } from "../../registry/motion-delivery.ts";
import { STAGING_ENV } from "../../registry/staging-release.ts";
import type { MotionRelease } from "../../apps/gateway/src/motion-metadata.ts";
import { gameFixtures } from "../releases/game-test-graphs.ts";
import { fileSha256 } from "./gateway-inventory.ts";

const execute = promisify(execFile);

function trustedSigner(
  app: string,
  environment: string | undefined,
  descriptor: string,
  release: MotionRelease,
  motionPartition?: string,
) {
  if (motionPartition !== undefined)
    return app === MOTION_PRODUCT &&
      environment === "test" &&
      motionPartition === TEST_MOTION_PARTITION
      ? "build-test-app"
      : undefined;
  if (environment === STAGING_ENV)
    return [MOTION_PRODUCT, GAME_PRODUCT].includes(app) ? "publish-staging-release" : undefined;
  if (app === MOTION_PRODUCT) return "ci";
  if (app === GAME_PRODUCT && environment === "test") {
    const fixture = gameFixtures.find(({ graph }) => graph === release.version);
    if (fixture)
      return fileSha256(descriptor) === fixture.descriptor ? "build-game-test" : undefined;
  }
  if (environment === "test" && Object.hasOwn(testApps, app)) return "build-test-app";
}

export async function verifyReleaseAttestation(
  directory: string,
  app: string,
  environment: string | undefined,
  release: MotionRelease,
  platformSource?: string,
  motionPartition?: string,
) {
  const descriptor = join(directory, "release.json");
  const signer = trustedSigner(app, environment, descriptor, release, motionPartition);
  const source =
    environment === STAGING_ENV && app === GAME_PRODUCT ? release.source : platformSource;
  if (app === "design" && (!source || !/^[0-9a-f]{40}$/u.test(source)))
    throw new Error("Design requires a platform builder SHA");
  if (!signer) throw new Error("No trusted build workflow for this App release");
  // The descriptor binds the product source and all file hashes; the certificate identifies the platform builder.
  try {
    await execute(
      "gh",
      [
        "attestation",
        "verify",
        descriptor,
        "--repo",
        "nexu-io/od-platform",
        "--cert-identity",
        `https://github.com/nexu-io/od-platform/.github/workflows/${signer}.yml@refs/heads/main`,
        "--source-ref",
        "refs/heads/main",
        ...(source ? ["--source-digest", source] : []),
        "--deny-self-hosted-runners",
        "--predicate-type",
        "https://slsa.dev/provenance/v1",
      ],
      { timeout: 120_000 },
    );
  } catch {
    throw new Error("App release provenance verification failed");
  }
}
