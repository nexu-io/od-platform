import type { MotionRouteStartup } from "./motion-route-startup.ts";
import type { ProductLoadingEntry } from "../packages/contracts/src/manifest.ts";

export const STARTUP_ASSET = ".od-startup.json";

export type DocumentStartup = Record<
  string,
  {
    loading?: ProductLoadingEntry;
    preload: string[];
    needsProductService?: true;
    explore?: MotionRouteStartup;
  }
>;
