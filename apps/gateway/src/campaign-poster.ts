import { readFile, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  MOTION_POSTER_ASSET,
  MOTION_POSTER_HOME,
  MOTION_POSTER_NAME,
} from "../../../registry/motion-poster.ts";
import { selectPlacements } from "../../shell/src/campaigns/selection.ts";
import type { campaignSource } from "./campaigns.ts";
import type { PublishedRegistry } from "./registry.ts";

type CampaignSnapshot = Awaited<ReturnType<ReturnType<typeof campaignSource>>>;

function wantsMotionPoster(
  request: Request,
  registry: PublishedRegistry,
  snapshot?: CampaignSnapshot,
) {
  const location = new URL(request.url);
  const product = registry.home?.split("/", 2)[1];
  if (
    !snapshot ||
    registry.home !== MOTION_POSTER_HOME ||
    !registry.products.some(({ name }) => name === product) ||
    !["GET", "HEAD"].includes(request.method) ||
    location.href !== `${location.origin}/` ||
    request.headers.get("Sec-Fetch-Dest") !== "document" ||
    request.headers.has("Cookie") ||
    request.headers.has("Authorization")
  ) {
    return false;
  }

  const { chosen } = selectPlacements(
    snapshot.document.campaigns,
    { product, path: registry.home, mode: "web", state: "signed-out" },
    snapshot.serverTime.getTime(),
  );
  return chosen.get("motion:launchModal")?.campaign.id === "black_friday_2026";
}

export async function readComposedPoster(root: string) {
  try {
    const asset = await readFile(join(root, MOTION_POSTER_ASSET), "utf8");
    if (!MOTION_POSTER_NAME.test(asset)) return;
    const file = join(root, "assets", asset);
    if ((await realpath(file)) === file && (await stat(file)).isFile()) return `/assets/${asset}`;
  } catch {
    // fail-open: shells built without the campaign poster can render normally.
    return undefined;
  }
}

export async function preloadCampaignPoster(
  html: string,
  request: Request,
  registry: PublishedRegistry,
  snapshot: CampaignSnapshot | undefined,
  resolvePoster: () => string | undefined | Promise<string | undefined>,
): Promise<string> {
  if (!wantsMotionPoster(request, registry, snapshot)) return html;
  const asset = await resolvePoster();
  if (
    !asset ||
    !/^(?:\/[\w-]+)+\/[\w.-]+$/u.test(asset) ||
    !MOTION_POSTER_NAME.test(basename(asset))
  ) {
    return html;
  }
  return html.replace(
    "</head>",
    () => `<link rel="preload" as="image" href="${asset}" fetchpriority="low"></head>`,
  );
}
