import type { StorageArea } from "@opendesignai/contracts";
import { expect, type Locator, type Page } from "@playwright/test";
import { browserStorage } from "../../apps/shell/src/storage/persistence.ts";

/** The shell's diagnostics log (`window.odShellDiagnostics`, diagnostics builds only). */
export type ShellEvent = {
  type:
    | "mount-start"
    | "mounted"
    | "mount-failed"
    | "unmounted"
    | "unmounted-late"
    | "traversal-without-index"
    | "unknown-settings-section";
  product?: string;
  leftoverNodes?: number;
  leakedSubscriptions?: number;
};

export async function shellEvents(page: Page): Promise<ShellEvent[]> {
  return page.evaluate(
    () =>
      (window as unknown as { odShellDiagnostics: { events: ShellEvent[] } }).odShellDiagnostics
        .events,
  );
}

/** Mount sessions not yet taken down, per product: starts minus unmounts (a failed one too). */
export async function liveMounts(page: Page): Promise<Record<string, number>> {
  const live: Record<string, number> = {};
  for (const event of await shellEvents(page)) {
    if (!event.product) continue;
    const delta = event.type === "mount-start" ? 1 : event.type === "unmounted" ? -1 : 0;
    live[event.product] = (live[event.product] ?? 0) + delta;
  }
  return live;
}

/** Every unmount so far removed all its nodes and subscriptions. */
export async function expectCleanUnmounts(page: Page): Promise<void> {
  const dirty = (await shellEvents(page)).filter(
    (event) =>
      event.type === "unmounted" && (event.leftoverNodes !== 0 || event.leakedSubscriptions !== 0),
  );
  expect(dirty).toEqual([]);
}

export function shellNav(page: Page): Locator {
  return page.locator(".od-frame__header").getByRole("navigation");
}

export async function openHeaderSettings(page: Page): Promise<void> {
  const header = page.getByRole("banner");
  const settings = header.getByRole("link", { name: "Settings", exact: true });
  if (!(await settings.isVisible())) {
    await header.getByRole("button", { name: "Account menu", exact: true }).click();
  }
  await settings.click();
}

export function productRoot(page: Page, name?: string): Locator {
  return page.locator(name ? `[data-od-product="${name}"]` : "[data-od-product]");
}

/** Collects console messages, to check what a product logged. */
export function consoleLog(page: Page): string[] {
  const lines: string[] = [];
  page.on("console", (message) => lines.push(message.text()));
  return lines;
}

/**
 * A test product's report that its router saw a URL outside its base path, or rendered an
 * error or its catch-all page: the shell let a foreign URL through.
 */
export function sawForeignUrl(line: string): boolean {
  return /^\[(?:alpha|beta)\] (?:router saw|router error|no page)/.test(line);
}

/** Fails the test on any dialog the test did not expect. */
export function forbidDialogs(page: Page): void {
  page.on("dialog", (dialog) => {
    throw new Error(`unexpected ${dialog.type()} dialog: ${dialog.message()}`);
  });
}

/** `popstate` listeners on `window`, through the DevTools protocol (Chromium). */
export async function popstateListeners(page: Page): Promise<number> {
  const session = await page.context().newCDPSession(page);
  try {
    const { result } = await session.send("Runtime.evaluate", { expression: "window" });
    const { listeners } = await session.send("DOMDebugger.getEventListeners", {
      objectId: result.objectId ?? "",
    });
    return listeners.filter((listener) => listener.type === "popstate").length;
  } finally {
    await session.detach();
  }
}

/** Marks the page, so a test can tell that no reload happened. */
export async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { odTestNoReload: boolean }).odTestNoReload = true;
  });
}

export async function expectNotReloaded(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => (window as unknown as { odTestNoReload?: boolean }).odTestNoReload),
  ).toBe(true);
}

export async function storedValues(page: Page, area: StorageArea, keys: string[]) {
  const storage = await page.evaluateHandle(browserStorage, area);
  return storage.evaluate((store, names) => names.map((name) => store.getItem(name)), keys);
}

export async function storeValues(page: Page, area: StorageArea, values: Record<string, string>) {
  const storage = await page.evaluateHandle(browserStorage, area);
  await storage.evaluate((store, entries) => {
    for (const [key, value] of Object.entries(entries)) store.setItem(key, value);
  }, values);
}

export async function measureLayoutShifts(page: Page) {
  const shifts = await page.evaluate(async () => {
    if (!PerformanceObserver.supportedEntryTypes.includes("layout-shift")) {
      throw new Error("The browser does not report layout shifts");
    }
    const values: { value: number; header: boolean; sources: string[] }[] = [];
    function collect(entries: PerformanceEntry[]) {
      for (const entry of entries) {
        const shift = entry as PerformanceEntry & {
          value: number;
          hadRecentInput: boolean;
          sources: { node: Node | null }[];
        };
        if (shift.hadRecentInput) continue;
        const nodes = shift.sources
          .map(({ node }) => node)
          .filter((node) => node instanceof Element);
        values.push({
          value: shift.value,
          header: nodes.some((node) =>
            Boolean(
              node.matches(".od-frame__main") ||
              node.closest(".om-app-header, .od-frame__header, .od-breadcrumb, [data-od-startup]"),
            ),
          ),
          sources: nodes.map((node) => node.getAttribute("class") ?? node.nodeName),
        });
      }
    }
    const observer = new PerformanceObserver((list) => collect(list.getEntries()));
    observer.observe({ type: "layout-shift", buffered: true });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    collect(observer.takeRecords());
    observer.disconnect();
    return values;
  });
  return {
    shifts,
    cls: shifts.reduce((total, shift) => total + shift.value, 0),
    headerCls: shifts
      .filter((shift) => shift.header)
      .reduce((total, shift) => total + shift.value, 0),
  };
}
