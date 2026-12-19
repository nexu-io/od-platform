import { GAME_PRODUCT } from "./game-routing.ts";
import { MOTION_PRODUCT } from "./motion-delivery.ts";
import type { SidebarSettings } from "./sidebar.ts";
import { studioGame, studioHref, studioMotion } from "./studio.ts";

export const studioTasks = studioMotion.serviceBase + "/sidebar/tasks";
export const taskPath = "/cloud-api/super-agent/chats";
export const studioOwnerHeader = "x-od-sidebar-owner";
export const taskOwner = (account: string, workspace: string) =>
  encodeURIComponent(JSON.stringify([account, workspace]));
const sitePage = (path: string) => studioHref(path, GAME_PRODUCT);
export const studioDestinations = {
  create: sitePage("/agent"),
  explore: sitePage("/explore"),
  library: sitePage("/assets"),
  gameStudio: studioGame.mountBase,
  motionStudio: studioMotion.mountBase,
  designStudio: sitePage("/agent"),
  cinema: sitePage("/cinema"),
  shorts: sitePage("/studios/shorts"),
  marketing: sitePage("/studios/marketing"),
  explainer: sitePage("/studios/explainer"),
  image: sitePage("/create/text-to-image"),
  video: sitePage("/create/text-to-video"),
  audio: sitePage("/audio/music"),
  threeD: sitePage("/studios/3d"),
  plugins: sitePage("/plugins"),
  mcp: sitePage("/mcp-setup"),
};

export function studioSidebar(site: { game: boolean; forward: boolean }): SidebarSettings {
  const { gameStudio, ...pages } = studioDestinations;
  return {
    frames: [MOTION_PRODUCT],
    items: {
      ...(site.forward ? pages : { motionStudio: pages.motionStudio }),
      ...(site.game && { gameStudio }),
    },
    externalTasks: false,
    tasks: site.forward,
  };
}
