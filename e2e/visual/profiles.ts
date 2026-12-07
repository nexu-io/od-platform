import { resolve } from "node:path";
import { visualRegression } from "../env.ts";

const viewports = [
  { width: 1440, height: 900 },
  { width: 2000, height: 1200 },
  { width: 390, height: 844 },
];
const schemes = ["dark", "light"] as const;

export const visualProfiles = viewports.flatMap((viewport) =>
  schemes.map((colorScheme) => ({
    name: `${viewport.width}x${viewport.height}-${colorScheme}`,
    viewport,
    colorScheme,
    hasTouch: viewport.width === 390,
  })),
);

export const visualOutput = resolve(visualRegression.output);
export const pixelTolerance = 24;
