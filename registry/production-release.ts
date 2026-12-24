import { GAME_PRODUCT } from "./game-routing.ts";
import { MOTION_PRODUCT } from "./motion-delivery.ts";
import { RELEASE_DIGEST } from "./release.ts";

export const productionWeights: readonly number[] = Object.freeze([0, 1, 5, 25, 50, 100]);

export const production = {
  region: "us-east-1",
  account: "186593931982",
  bucket: "refly-prod-od-app-releases-186593931982",
  shellBucket: "refly-prod-od-gateway-assets-186593931982",
  prefix: "app-releases/prod/",
  table: "refly-prod-od-release-pointers",
  archiveReader: "arn:aws:iam::186593931982:role/refly-prod-od-app-releases-reader",
  shellReader: "arn:aws:iam::186593931982:role/refly-prod-od-gateway-assets-fixed-reader",
  pointerReader: "arn:aws:iam::186593931982:role/refly-prod-od-release-pointers-reader",
} as const;

export function isProductionApp(app: string) {
  return app === GAME_PRODUCT || app === MOTION_PRODUCT;
}

export function productionApp(app: string) {
  if (!isProductionApp(app)) throw new Error("Production delivery requires Game or Motion");
  return app;
}

export function imageRollout(image: string) {
  if (!RELEASE_DIGEST.test(image)) throw new Error("Expected a production image digest");
  return "prod-sha256-" + image.slice(7);
}
