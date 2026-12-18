import { GAME_PRODUCT } from "./game-routing.ts";
import { MOTION_PRODUCT } from "./motion-delivery.ts";
import type { SidebarSettings } from "./sidebar.ts";
import { studioApi, studioGame, studioHref, studioMotion } from "./studio.ts";

export const studioTasks = studioApi + "/site/cloud-api/super-agent/chats";
const sitePage = (path: string) => studioHref(path, GAME_PRODUCT);
export const studioDestinations = {
  create: sitePage("/agent"),
  explore: sitePage("/explore"),
  library: sitePage("/assets"),
  gameStudio: studioGame.mountBase,
  motionStudio: studioMotion.mountBase,
  designStudio: sitePage("/design"),
  image: sitePage("/create/text-to-image"),
  video: sitePage("/create/text-to-video"),
  audio: sitePage("/audio/music"),
  threeD: sitePage("/studios/3d"),
  plugins: sitePage("/plugins"),
  mcp: sitePage("/mcp-setup"),
};

export function studioSidebar(site: { game: boolean; forward: boolean }): SidebarSettings {
  const { gameStudio, motionStudio } = studioDestinations;
  return {
    frames: [MOTION_PRODUCT],
    items: site.forward ? studioDestinations : { motionStudio, ...(site.game && { gameStudio }) },
    tasks: site.forward,
  };
}
