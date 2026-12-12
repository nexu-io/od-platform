import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Download, type Locator, type Page } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { markPage, expectNotReloaded, openHeaderSettings, shellEvents } from "../tests/helpers.ts";
import { motionPaths } from "./motion-api.ts";

const motion = "motion";
const projectId = motionSmoke.projectId ?? motionSmoke.mockProjectId;
const editorPath = `/${motion}/editor/${encodeURIComponent(projectId)}`;
const mountSelector = `[data-od-product="${motion}"]`;
const exportTimeout = motionSmoke.baseURL ? 120_000 : 10_000;
const imageMode = !motionSmoke.baseURL && Boolean(motionSmoke.image);

test.beforeAll(() => {
  if (motionSmoke.baseURL && !motionSmoke.projectId) {
    throw new Error("Set OD_SMOKE_PROJECT_ID to the prepared Motion project on OD_SMOKE_BASE_URL");
  }
  if (!motionSmoke.baseURL && !imageMode && !motionSmoke.shellDir) {
    throw new Error("Set OD_SMOKE_IMAGE or OD_SMOKE_SHELL_DIR to run Motion locally");
  }
});

function motionRoot(page: Page) {
  return page.locator(`.od-product-root${mountSelector}`);
}

async function expectMotionEditorChrome(page: Page) {
  await expect(motionRoot(page).locator(".om-app-header")).toBeVisible();
  await expect(page.locator(".od-frame__header, .od-breadcrumb")).toHaveCount(0);
}

async function openMp4Export(root: Locator, local: boolean) {
  await root.getByTestId("header-export").click();
  const dialog = root.getByTestId("export-dialog");
  await expect(dialog).toBeVisible();
  const format = dialog.getByRole("combobox", { name: "Format" });
  if (!(await format.isVisible()))
    await dialog.getByText("Export settings", { exact: true }).click();
  await format.click();
  await root.getByRole("option", { name: "MP4", exact: true }).click();
  const browserExport = dialog.getByRole("switch", { name: "Browser export (Beta)" });
  if ((await browserExport.isChecked()) !== local) await browserExport.click();
  return dialog;
}

async function expectMp4(download: Download, downloadButton: Locator) {
  expect(download.suggestedFilename()).toMatch(/\.mp4$/i);
  await expect(downloadButton).toHaveAccessibleName(`Download ${download.suggestedFilename()}`);
  const bytes = await readFile(await download.path());
  expect(bytes.length).toBeGreaterThan(8);
  expect(bytes.toString("ascii", 4, 8)).toBe("ftyp");
}

async function expectExplore(page: Page) {
  await expect(page).toHaveURL(/\/motion\/explore$/);
  await expect(motionRoot(page)).toHaveCount(1);
  await expect(
    motionRoot(page).getByRole("navigation", { name: "Explore", exact: true }),
  ).toBeVisible();
}

test("redirects from the shell home and mounts Motion with isolated styles", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const [runtime, account] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === motionPaths.runtime),
    page.waitForResponse((response) => new URL(response.url()).pathname === motionPaths.account),
    page.goto("/", { waitUntil: "domcontentloaded" }).then(() => expectExplore(page)),
  ]);
  await expect(motionRoot(page).getByRole("navigation", { name: "Creative studio" })).toBeVisible();
  expect(runtime.status()).toBe(200);
  expect(account.status()).toBe(200);
  const summary: { authenticated?: boolean; billing?: { plan?: string; unavailable?: boolean } } =
    await account.json();
  expect(summary.authenticated).toBe(true);
  expect(summary.billing?.plan).toBeTruthy();
  expect(summary.billing?.unavailable).not.toBe(true);

  const styles = await page.evaluate(() => {
    const host: string[] = [];
    const unmarkedHost: string[] = [];
    const lightningFallback: string[] = [];
    for (const sheet of document.styleSheets) {
      if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
      const css = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
      const source = sheet.href ? new URL(sheet.href).pathname : "<style>";
      if (sheet.ownerNode instanceof Element && sheet.ownerNode.hasAttribute("data-od-host")) {
        host.push(source);
      } else if (/@layer od(?:[.,\s]|$)/m.test(css)) {
        unmarkedHost.push(source);
      }
      if (css.includes("--lightningcss-")) lightningFallback.push(source);
    }
    return { host, unmarkedHost, lightningFallback };
  });
  expect(styles.host).toContain("<style>");
  expect(styles.host.some((source) => source.endsWith(".css"))).toBe(true);
  expect(styles.unmarkedHost).toEqual([]);
  expect(styles.lightningFallback).toEqual([]);
  expect(errors).toEqual([]);
});

test("keeps Explore content below creative navigation at desktop widths", async ({
  page,
}, testInfo) => {
  await page.goto("/motion/explore", { waitUntil: "domcontentloaded" });
  await expectExplore(page);
  const root = motionRoot(page);
  const header = root.locator(".om-app-header");
  const heading = root
    .getByRole("heading", { name: /^(?:Explore$|Create Unlimited\b)/u })
    .filter({ visible: true });
  for (const width of [1440, 2000]) {
    await page.setViewportSize({ width, height: 1000 });
    // IntersectionObserver can report a ratio just below one for a fully visible fractional box.
    await expect(heading).toBeInViewport({ ratio: 0.999999 });
    const bounds = await header.boundingBox();
    expect((await heading.boundingBox())?.y).toBeGreaterThanOrEqual(
      bounds ? bounds.y + bounds.height : Infinity,
    );
    if (await header.locator("[data-od-header-slot=brand] .od-brand").isVisible()) {
      await expect(page.getByRole("banner")).toHaveCount(1);
      await expect(page.getByRole("combobox", { name: "Switch product" })).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
    }
    await testInfo.attach(`motion-explore-${width}`, {
      body: await page.screenshot({
        animations: "disabled",
        clip: { x: 0, y: 0, width, height: 180 },
      }),
      contentType: "image/png",
    });
  }
});

test("redirects the old editor link and downloads a completed server render", async ({ page }) => {
  const editorChunks: number[] = [];
  page.on("response", (response) => {
    if (/\/Motion(?:Studio|Editor)Host-[^/]+\.js$/.test(new URL(response.url()).pathname)) {
      editorChunks.push(response.status());
    }
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expectExplore(page);
  await page.goto(`/editor/${encodeURIComponent(projectId)}`, { waitUntil: "commit" });
  await expect(page).toHaveURL((url) => url.pathname === editorPath);
  const root = motionRoot(page);
  const openExport = root.getByTestId("header-export");
  await expect(openExport).toBeVisible();
  expect(editorChunks).toContain(200);
  expect(
    await root.evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const main = element.closest(".od-frame__main");
      return (
        main !== null &&
        Math.abs(top - main.getBoundingClientRect().top) < 1 &&
        Math.abs(left) < 1 &&
        Math.abs(right - document.documentElement.clientWidth) < 1 &&
        Math.abs(bottom - window.innerHeight) < 1
      );
    }),
  ).toBe(true);

  const dialog = await openMp4Export(root, false);

  const [receipt] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `${motionPaths.project(projectId)}/render`,
    ),
    dialog.getByTestId("renders-export").click(),
  ]);
  expect(receipt.ok(), "Motion must accept the server render").toBe(true);
  const { jobId, filename }: { jobId: string; filename: string } = await receipt.json();
  expect(jobId).toBeTruthy();
  expect(filename).toMatch(/\.mp4$/i);

  const renderPath = motionPaths.render(jobId);
  const downloadName = motionSmoke.baseURL
    ? new RegExp(`^Download .+-${jobId.slice(0, 6)}\\.mp4$`, "i")
    : `Download ${filename}`;
  const downloadButton = dialog.getByRole("button", { name: downloadName, exact: true });
  await expect(downloadButton).toBeEnabled({ timeout: exportTimeout });
  const [download, view] = await Promise.all([
    page.waitForEvent("download"),
    page.waitForResponse(
      (response) =>
        response.request().method() === "HEAD" &&
        new URL(response.url()).pathname === `${renderPath}/view`,
    ),
    downloadButton.click(),
  ]);
  expect(view.status()).toBe(200);
  await expectMp4(download, downloadButton);
});

test("keeps the Motion editor header during and after lazy Export loading", async ({
  page,
}, testInfo) => {
  test.skip(motionSmoke.compatibility || Boolean(motionSmoke.baseURL), "Uses the composed fixture");
  const queueModule = Promise.withResolvers<void>();
  await page.route("**/assets/RenderQueuePanel-*.js", async (route) => {
    await queueModule.promise;
    await route.continue();
  });
  const editor = motionRoot(page);
  const trigger = editor.getByTestId("header-export");
  const dialog = editor.getByRole("dialog", { name: "Export", exact: true });
  try {
    await page.goto(editorPath, { waitUntil: "commit" });
    await expect(trigger).toBeVisible();
    await expectMotionEditorChrome(page);
    await trigger.click();
    await expect(dialog.getByRole("status")).toHaveText("Loading…");
    await expectMotionEditorChrome(page);
    await testInfo.attach("export-loading", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  } finally {
    queueModule.resolve();
  }
  await expect(dialog.getByText("Export settings", { exact: true })).toBeVisible();
  await expectMotionEditorChrome(page);
  await testInfo.attach("export-ready", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expectMotionEditorChrome(page);
});

test("keeps the Motion editor header through layout, MCP and version history overlays", async ({
  page,
}) => {
  test.skip(motionSmoke.compatibility || Boolean(motionSmoke.baseURL), "Uses the composed fixture");
  await page.goto(editorPath, { waitUntil: "commit" });
  const editor = motionRoot(page);
  const layout = editor.getByRole("button", { name: "Panels and layout", exact: true });
  await layout.click();
  const menu = editor.getByRole("menu", { name: "Panels and layout" });
  await expect(menu.getByRole("menuitemradio", { name: "Focus preview" })).toBeVisible();
  await expectMotionEditorChrome(page);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await editor.locator(".motion-project-agent-trigger").click();
  const popover = editor.getByRole("dialog", { name: "MCP", exact: true });
  await expect(popover).toBeVisible();
  await expectMotionEditorChrome(page);
  await popover.getByRole("button", { name: "Close", exact: true }).click();
  await expect(popover).toBeHidden();

  await editor.getByRole("button", { name: "Version history", exact: true }).click();
  const history = editor.getByTestId("history-popover");
  await expect(history.getByText("Version history", { exact: true })).toBeVisible();
  await expectMotionEditorChrome(page);
  await history.getByRole("button", { name: "Close", exact: true }).click();
  await expect(history).toBeHidden();
  await expectMotionEditorChrome(page);
});

test("downloads an MP4 from the browser without creating a server render", async ({ page }) => {
  test.skip(
    !motionSmoke.baseURL,
    "Browser export needs a real Motion preview and an editable project",
  );
  await page.goto(editorPath, { waitUntil: "domcontentloaded" });
  const root = motionRoot(page);
  await expect(root.getByTestId("header-export")).toBeVisible();
  const dialog = await openMp4Export(root, true);
  const browserRow = dialog.getByText(/^Browser export · MP4\b/).locator("../../..");
  const downloadButton = browserRow.getByRole("button", { name: /^Download .*\.mp4$/i });
  const serverJobs: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && pathname.endsWith("/render")) serverJobs.push(pathname);
  });
  await dialog.getByTestId("renders-export").click();
  await expect(downloadButton).toBeEnabled({ timeout: exportTimeout });
  const [download] = await Promise.all([page.waitForEvent("download"), downloadButton.click()]);
  expect(download.url()).toMatch(/^blob:/);
  await expectMp4(download, downloadButton);
  expect(serverJobs).toEqual([]);
});

test("unmounts Motion cleanly in settings and remounts with the shell theme", async ({
  page,
  context,
  baseURL,
}) => {
  if (baseURL) {
    await context.addCookies([{ name: "od_bf_magi2_modal_seen", value: "1", url: baseURL }]);
  }
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expectExplore(page);
  const root = motionRoot(page);
  const motionStudio = root.locator("[data-motion-studio]");
  const html = page.locator("html");
  const initial = await html.getAttribute("data-theme");
  expect(["light", "dark"]).toContain(initial);
  await expect(motionStudio).toHaveAttribute("data-theme", initial ?? "");
  await markPage(page);
  const hasDiagnostics = !imageMode && (await page.evaluate(() => "odShellDiagnostics" in window));
  if (!motionSmoke.baseURL && !imageMode) {
    expect(
      hasDiagnostics,
      "Local Motion unmount checks require diagnostics. Run bash scripts/smoke-motion.sh .compose/motion.tgz",
    ).toBe(true);
  }
  const motionUnmounts = async () =>
    (await shellEvents(page)).filter(
      (event) => event.product === motion && event.type === "unmounted",
    );
  if (hasDiagnostics) expect(await motionUnmounts()).toEqual([]);
  let expectedUnmounts = 0;

  for (const theme of initial === "dark" ? ["light", "dark"] : ["dark", "light"]) {
    await openHeaderSettings(page);
    await page.getByRole("link", { name: "Appearance", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await expect(page.locator(mountSelector)).toHaveCount(0);
    if (hasDiagnostics) {
      expectedUnmounts += 1;
      await expect
        .poll(motionUnmounts)
        .toEqual(
          Array.from({ length: expectedUnmounts }, () =>
            expect.objectContaining({ leftoverNodes: 0, leakedSubscriptions: 0 }),
          ),
        );
    }

    await page.getByLabel("Theme", { exact: true }).selectOption(theme);
    await expect(html).toHaveAttribute("data-theme", theme);
    await page.goBack();
    await page.goBack();
    await expectExplore(page);
    await expectNotReloaded(page);
    await expect(motionStudio).toHaveAttribute("data-theme", theme);
  }
});

test("records the shell first paint and editor opening as JSON", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const observer = new PerformanceObserver((list) => {
      const latest = list.getEntries().at(-1);
      if (latest) performance.measure("motion-lcp", { start: 0, end: latest.startTime });
    });
    observer.observe({ type: "largest-contentful-paint", buffered: true });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expectExplore(page);
  await page.waitForFunction(
    () =>
      performance.getEntriesByName("first-contentful-paint").length > 0 &&
      performance.getEntriesByName("motion-lcp").length > 0,
  );
  const firstPaint = await page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return {
      ttfbMs: navigation.responseStart,
      fcpMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0,
      lcpMs: performance.getEntriesByName("motion-lcp").at(-1)?.duration ?? 0,
    };
  });
  const exploreResources = await resources(page);

  await page.goto(editorPath, { waitUntil: "domcontentloaded" });
  await expect(motionRoot(page).getByTestId("header-export")).toBeVisible();
  const editorOpenMs = await page.evaluate(() => performance.now());
  const report = {
    ...firstPaint,
    editorOpenMs,
    resources: { explore: exploreResources, editor: await resources(page) },
  };
  for (const value of [report.ttfbMs, report.fcpMs, report.lcpMs, report.editorOpenMs]) {
    expect(Number.isFinite(value) && value > 0).toBe(true);
  }
  for (const entries of Object.values(report.resources)) {
    expect(entries.some(({ path }) => path.endsWith(".js"))).toBe(true);
    expect(entries.some(({ path }) => path.endsWith(".css"))).toBe(true);
  }
  const path = testInfo.outputPath("motion-first-load.json");
  await writeFile(path, JSON.stringify(report, null, 2) + "\n");
  await testInfo.attach("motion-first-load.json", { path, contentType: "application/json" });
});

function resources(page: Page) {
  return page.evaluate(() =>
    (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).flatMap((entry) => {
      const url = new URL(entry.name);
      if (url.origin !== location.origin || !/\.(?:js|css)$/.test(url.pathname)) return [];
      return [
        { path: url.pathname, durationMs: entry.duration, transferBytes: entry.transferSize },
      ];
    }),
  );
}
