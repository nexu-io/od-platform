import { productionOrigin } from "./production-site.ts";
import type { SidebarSettings } from "./sidebar.ts";

export const appsPages: SidebarSettings["items"] = {
  create: "/agent",
  explore: "/explore",
  library: "/assets",
  gameStudio: "/studios/game",
  motionStudio: "/agent",
  cinema: "/cinema",
  shorts: "/studios/shorts",
  marketing: "/studios/marketing",
  explainer: "/studios/explainer",
  image: "/create/text-to-image",
  video: "/create/text-to-video",
  audio: "/audio/music",
  threeD: "/studios/3d",
  plugins: "/plugins",
  mcp: "/mcp-setup",
};
export const localSidebar: SidebarSettings = {
  frames: ["design"],
  items: { ...appsPages, designStudio: "/design" },
  tasks: true,
  appsLinks: true,
};

export function appsHref(path: string) {
  return productionOrigin + path;
}

export function isAppsExit(href: string) {
  return (
    href.startsWith(productionOrigin + "/") &&
    Object.values(appsPages).includes(new URL(href).pathname)
  );
}
