import type { Page } from "@playwright/test";

interface PaintSample {
  scheme: string;
  theme: string | null;
  background: string;
  time: number;
}

declare global {
  interface Window {
    visualPaintSamples?: PaintSample[];
  }
}

export async function observeFirstPaint(page: Page) {
  await page.addInitScript(() => {
    const samples: PaintSample[] = [];
    window.visualPaintSamples = samples;
    let frames = 0;
    function sample(time: number) {
      const root = document.documentElement;
      if (root) {
        const css = getComputedStyle(root);
        const next = {
          scheme: css.colorScheme,
          theme: root.getAttribute("data-theme"),
          background: css.backgroundColor,
          time: Math.round(time),
        };
        const last = samples.at(-1);
        if (
          last?.scheme !== next.scheme ||
          last.theme !== next.theme ||
          last.background !== next.background
        ) {
          samples.push(next);
        }
      }
      frames += 1;
      if (frames < 120) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
}

export async function appearanceEvidence(page: Page) {
  return page.evaluate(() => ({
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    themeColor: document.querySelector("meta[name='theme-color']")?.getAttribute("content"),
    viewportDpr: devicePixelRatio,
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    firstContentfulPaint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    paints: window.visualPaintSamples ?? [],
    icons: [...document.querySelectorAll<HTMLLinkElement>("link[rel~='icon']")].map((icon) => ({
      path: new URL(icon.href).pathname,
      sizes: icon.sizes.value,
      type: icon.type,
    })),
    brandImages: [
      ...document.querySelectorAll<HTMLImageElement>("header img, img[alt*='OpenDesign']"),
    ]
      .filter((img) => img.clientWidth)
      .map((img) => ({
        path: img.currentSrc.startsWith("http") ? new URL(img.currentSrc).pathname : "",
        intrinsic: [img.naturalWidth, img.naturalHeight],
        display: [img.clientWidth, img.clientHeight],
      })),
  }));
}
