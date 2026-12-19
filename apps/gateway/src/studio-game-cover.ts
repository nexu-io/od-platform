import { ogsdApi } from "../../../registry/ogsd-game.ts";
import { studioApi } from "../../../registry/studio.ts";

export const studioCoverBase = studioApi + "/site/motion-api/games/";

export function studioCoverPath(path: string, method: string) {
  if ((method !== "GET" && method !== "HEAD") || !path.startsWith(studioCoverBase)) return;
  const file = path.slice(studioCoverBase.length);
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*\/play\/cover\.(?:webp|png|jpe?g|gif|avif)$/u.test(file))
    return ogsdApi + "/games/" + file;
}
