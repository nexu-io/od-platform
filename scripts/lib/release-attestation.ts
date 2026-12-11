import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { MOTION_PRODUCT } from "../../registry/motion-delivery.ts";
import { STAGING_ENV } from "../../registry/staging-release.ts";
import type { MotionRelease } from "../../apps/gateway/src/motion-metadata.ts";

const execute = promisify(execFile);

export async function verifyReleaseAttestation(
  directory: string,
  app: string,
  environment: string | undefined,
  release: MotionRelease,
) {
  const signer =
    environment === STAGING_ENV
      ? [MOTION_PRODUCT, GAME_PRODUCT].includes(app)
        ? "publish-staging-release"
        : undefined
      : app === "design"
        ? "publish-design-test"
        : app === MOTION_PRODUCT
          ? "ci"
          : undefined;
  if (!signer) throw new Error("No trusted build workflow for this App release");
  // The descriptor binds the product source and all file hashes; the certificate identifies the platform builder.
  try {
    await execute(
      "gh",
      [
        "attestation",
        "verify",
        join(directory, "release.json"),
        "--repo",
        "nexu-io/od-platform",
        "--cert-identity",
        `https://github.com/nexu-io/od-platform/.github/workflows/${signer}.yml@refs/heads/main`,
        "--source-ref",
        "refs/heads/main",
        ...(environment === STAGING_ENV && app === GAME_PRODUCT
          ? ["--source-digest", release.source]
          : []),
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
