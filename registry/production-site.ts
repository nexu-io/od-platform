import { ogsdBase } from "./ogsd-game.ts";

export const productionOrigin = "https://apps.open-design.ai";
export const productionGameShell = ogsdBase + "/_shell";
export const productionPreview = "https://preview.open-design.app";

export function productionStudio(path: string) {
  return path === ogsdBase || path.startsWith(ogsdBase + "/");
}
