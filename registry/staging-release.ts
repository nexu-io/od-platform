import { GAME_PRODUCT } from "./game-routing.ts";
import { isRecord, isReleaseVersion, MOTION_PRODUCT } from "./motion-delivery.ts";

export const STAGING_ENV = "staging";
export const STAGING_REGION = "us-east-1";
export const STAGING_ACCOUNT = "186593931982";
export const STAGING_POINTER_TABLE = "refly-staging-od-release-pointers";
export const STAGING_POINTER_READER =
  "arn:aws:iam::186593931982:role/refly-staging-od-release-pointers-reader";
export const STAGING_POINTER_PUBLISHER =
  "arn:aws:iam::186593931982:role/refly-staging-od-release-pointers-publisher";
export const STAGING_ARCHIVE_BUCKET = "refly-staging-od-gateway-assets-186593931982";
export const STAGING_ARCHIVE_READER =
  "arn:aws:iam::186593931982:role/refly-staging-od-gateway-assets-fixed-reader";
export const STAGING_APP_ARCHIVE_PREFIX = "app-releases/staging/";
export const STAGING_MOTION_SERVICE =
  "http://od-staging-motion-stub.od-platform-staging.svc.cluster.local";
export const STAGING_GAME_SERVICE =
  "http://od-staging-game-stub.od-platform-staging.svc.cluster.local";

export function stagingServicesAreIsolated(registry: {
  products: { name: string; serviceUrl?: string }[];
  appDelivery?: string[];
}) {
  return registry.products.every(
    ({ name, serviceUrl }) =>
      !serviceUrl ||
      (name === MOTION_PRODUCT && serviceUrl === STAGING_MOTION_SERVICE) ||
      (name === GAME_PRODUCT &&
        serviceUrl === STAGING_GAME_SERVICE &&
        registry.appDelivery?.includes(name)),
  );
}

export function stagingMetadataMatches(value: unknown, staging: boolean) {
  if (!isRecord(value)) return !staging;
  return staging
    ? value.environment === STAGING_ENV && isReleaseVersion(value.hostFingerprint)
    : value.environment !== STAGING_ENV;
}
export const STAGING_SHELL_PUBLISHER =
  "arn:aws:iam::186593931982:role/refly-staging-od-gateway-assets-publisher";
export const STAGING_GAME_ARTIFACT_PUBLISHER =
  "arn:aws:iam::186593931982:role/refly-staging-od-game-artifact-publisher";
