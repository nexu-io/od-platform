import { MOTION_PRODUCT } from "./motion-delivery.ts";
import { scenes, publicModel } from "./sidebar-media.ts";
import { productionOrigin } from "./production-site.ts";
import type { SidebarSettings } from "./sidebar.ts";

export const appsPages: SidebarSettings["items"] = {
  create: "/agent",
  explore: "/explore",
  library: "/assets",
  gameStudio: "/studios/game",
  motionStudio: "/agent",
  designStudio: "/agent",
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
  frames: ["design", "motion"],
  items: { ...appsPages, designStudio: "/design", motionStudio: "/motion" },
  tasks: true,
  appsLinks: true,
};

export function appsHref(path: string) {
  return productionOrigin + path;
}

const visual = new Set([...scenes.image, ...scenes.video].map((scene) => "/create/" + scene));
const audio = new Set(scenes.audio.map((scene) => "/audio/" + scene));

export function isAppsExit(href: string) {
  if (!href.startsWith(productionOrigin + "/") || !URL.canParse(href)) return false;
  const { pathname, searchParams: params } = new URL(href);
  if (href !== appsHref(pathname + (params.size ? "?" + params : ""))) return false;
  if (pathname === appsPages.create)
    return (
      !params.size ||
      (params.size === 1 && params.get("mode") === MOTION_PRODUCT) ||
      params.toString() === "mode=design&scene=prototype"
    );
  const media = visual.has(pathname);
  if (!media && !audio.has(pathname) && !Object.values(appsPages).includes(pathname)) return false;
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) return false;
    if (key === "entry" && value === "workspace" && (media || pathname === appsPages.explore))
      continue;
    if (key === "model" && publicModel(pathname, value)) continue;
    return false;
  }
  return true;
}
