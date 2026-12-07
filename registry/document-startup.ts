import type { ProductLoadingEntry } from "../packages/contracts/src/manifest.ts";

export const STARTUP_ASSET = ".vite/od-startup.json";

export type DocumentStartup = Record<string, { loading?: ProductLoadingEntry; preload: string[] }>;
