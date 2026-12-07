import type { Browser } from "@playwright/test";

export const profile = {
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  locale: "en-US",
  colorScheme: "dark",
  serviceWorkers: "block",
  cpuSlowdown: 4,
  network: { latencyMs: 150, downloadBytesPerSecond: 300_000, uploadBytesPerSecond: 100_000 },
} as const;

type Observation = { observeMs: number; readySelector: string };
type LayoutShift = PerformanceEntry & { value: number; hadRecentInput: boolean };

declare global {
  interface Window {
    readPerfComparison: ReturnType<typeof installObservers>;
  }
}

function installObservers({ observeMs, readySelector }: Observation) {
  const collect = (type: string) => {
    const entries: PerformanceEntry[] = [];
    const observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
    observer.observe({ type, buffered: type !== "longtask" });
    return () =>
      [...entries, ...observer.takeRecords()].filter((item) => item.startTime <= observeMs);
  };
  const paints = collect("paint");
  const largestPaints = collect("largest-contentful-paint");
  const shifts = collect("layout-shift");
  const tasks = collect("longtask");

  let readyMs: number | null = null;
  function sampleReadiness() {
    if (performance.now() > observeMs) return;
    for (const element of document.querySelectorAll(readySelector)) {
      const { width, height } = element.getBoundingClientRect();
      if (width > 0 && height > 0 && element.checkVisibility({ visibilityProperty: true })) {
        readyMs = performance.now();
        return;
      }
    }
    requestAnimationFrame(sampleReadiness);
  }
  requestAnimationFrame(sampleReadiness);

  function read() {
    let cls = 0;
    let session = 0;
    let firstShift = -Infinity;
    let lastShift = -Infinity;
    for (const { startTime, value, hadRecentInput } of shifts() as LayoutShift[]) {
      if (hadRecentInput) continue;
      if (startTime - firstShift >= 5_000 || startTime - lastShift >= 1_000) {
        firstShift = startTime;
        session = 0;
      }
      lastShift = startTime;
      session += value;
      cls = Math.max(cls, session);
    }

    const lastLongTaskEndMs = tasks().reduce(
      (lastEnd, { startTime, duration }) => Math.max(lastEnd, startTime + duration),
      0,
    );
    const tti = readyMs === null ? null : Math.max(readyMs, lastLongTaskEndMs) + 500;
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return {
      ttfbMs: navigation.responseStart,
      fcpMs: paints().find(({ name }) => name === "first-contentful-paint")?.startTime ?? null,
      lcpMs: largestPaints().at(-1)?.startTime ?? null,
      cls,
      ttiProxyMs: tti !== null && tti <= observeMs ? tti : null,
      readyMs,
      lastLongTaskEndMs,
      timeOrigin: performance.timeOrigin,
    };
  }

  window.readPerfComparison = read;
  return read;
}

export async function measurePage(browser: Browser, url: string, observation: Observation) {
  const { network, cpuSlowdown, ...contextOptions } = profile;
  const context = await browser.newContext(contextOptions);
  try {
    await context.addInitScript(installObservers, observation);
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.setCacheDisabled", { cacheDisabled: true });
    await session.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: network.latencyMs,
      downloadThroughput: network.downloadBytesPerSecond,
      uploadThroughput: network.uploadBytesPerSecond,
      connectionType: "cellular4g",
    });
    await session.send("Emulation.setCPUThrottlingRate", { rate: cpuSlowdown });

    const response = await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
    if (!response?.ok())
      throw new Error(`Navigation returned HTTP ${response?.status() ?? "unknown"}`);
    const initialOrigin = await page.evaluate((selector) => {
      document.querySelector(selector);
      return performance.timeOrigin;
    }, observation.readySelector);
    await page.waitForFunction((ms) => performance.now() >= ms, observation.observeMs, {
      polling: 100,
      timeout: observation.observeMs + 10_000,
    });
    const { timeOrigin, ...metrics } = await page.evaluate(() => window.readPerfComparison());
    if (timeOrigin !== initialOrigin)
      throw new Error("The page navigated again during observation");
    return { ...metrics, finalUrl: page.url() };
  } finally {
    await context.close();
  }
}
