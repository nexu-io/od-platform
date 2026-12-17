import config from "./game-test-overlay.json" with { type: "json" };
import game from "./game-mount.json" with { type: "json" };
import { overlayOrigin } from "./ogsd-game.ts";

export const overlay = {
  origin: overlayOrigin,
  service: game.serviceUrl,
  ...config,
  preview: game.previewOrigin,
  bucket: "/",
};
