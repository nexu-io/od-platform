import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "@playwright/test";
import { pixelTolerance } from "./profiles.ts";

export async function comparePixels(
  browser: Browser,
  baselineImage: Buffer,
  candidateImage: Buffer,
  directory: string,
  prefix = "",
) {
  const page = await browser.newPage();
  try {
    const result = await page.evaluate(
      async ({ baseline, candidate, tolerance }) => {
        const [left, right] = await Promise.all(
          [baseline, candidate].map(async (png) => {
            const img = new Image();
            img.src = "data:image/png;base64," + png;
            await img.decode();
            return img;
          }),
        );
        if (!left || !right) throw new Error("Comparison images unavailable");
        const { width, height } = left;
        if (right.width !== width || right.height !== height)
          throw new Error("Unequal image sizes");
        const canvas = (w: number) => {
          const node = document.createElement("canvas");
          node.width = w;
          node.height = height;
          const context = node.getContext("2d");
          if (!context) throw new Error("Canvas unavailable");
          return context;
        };
        const side = canvas(width * 2);
        side.drawImage(left, 0, 0);
        side.drawImage(right, width, 0);
        const reference = side.getImageData(0, 0, width, height);
        const current = side.getImageData(width, 0, width, height);
        const heatmap = canvas(width);
        const heat = heatmap.createImageData(width, height);
        let changed = 0;
        for (let i = 0; i < heat.data.length; i += 4) {
          const red = reference.data[i] ?? 0;
          const green = reference.data[i + 1] ?? 0;
          const blue = reference.data[i + 2] ?? 0;
          const diff = Math.max(
            Math.abs(red - (current.data[i] ?? 0)),
            Math.abs(green - (current.data[i + 1] ?? 0)),
            Math.abs(blue - (current.data[i + 2] ?? 0)),
          );
          const changedPixel = diff > tolerance;
          const gray = Math.round((red + green + blue) / 10);
          if (changedPixel) changed += 1;
          heat.data.set(changedPixel ? [255, 30, 90, 255] : [gray, gray, gray, 255], i);
        }
        heatmap.putImageData(heat, 0, 0);
        return {
          comparison: side.canvas.toDataURL("image/png").split(",")[1] ?? "",
          heatmap: heatmap.canvas.toDataURL("image/png").split(",")[1] ?? "",
          fraction: changed / (width * height),
        };
      },
      {
        baseline: baselineImage.toString("base64"),
        candidate: candidateImage.toString("base64"),
        tolerance: pixelTolerance,
      },
    );
    await Promise.all([
      writeFile(
        join(directory, prefix + "comparison.png"),
        Buffer.from(result.comparison, "base64"),
      ),
      writeFile(join(directory, prefix + "heatmap.png"), Buffer.from(result.heatmap, "base64")),
    ]);
    return result.fraction;
  } finally {
    await page.close();
  }
}
