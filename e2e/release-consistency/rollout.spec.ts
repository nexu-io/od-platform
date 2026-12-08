import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CAMPAIGNS_PATH, CAMPAIGNS_TTL_MS } from "../../registry/campaign-schema.ts";
import { RELEASE_HEADER, RELEASE_META } from "../../registry/release.ts";
import { createCluster } from "./cluster.ts";

async function expectLocaleHint(page: Page, locale: string, asset?: string) {
  const raw = await page.locator("#od-initial-theme").getAttribute("data-od-locales");
  expect(raw).not.toBeNull();
  const map = JSON.parse(raw!) as Record<string, string>;
  const href = map[locale];
  expect(href).toBeTruthy();
  if (asset) expect(href).toBe(`/${asset}`);
  await expect(page.locator(`link[rel="modulepreload"][href="${href}"]`)).toHaveCount(1);
}

test("serves both release asset graphs across a rolling deployment and rollback", async ({
  context,
  request,
}, info) => {
  const cluster = await createCluster(request);
  const preloadErrors: string[] = [];
  const assetFailures: string[] = [];
  try {
    const a = cluster.release("A");
    const b = cluster.release("B");
    expect(a.digest).not.toBe(b.digest);
    const frA = cluster.uniqueAsset("A", "fr");
    const frB = cluster.uniqueAsset("B", "fr");
    const deA = cluster.uniqueAsset("A", "de");

    await context.exposeBinding("recordPreloadError", ({ page }) => preloadErrors.push(page.url()));
    await context.addInitScript(() => {
      const record = (window as unknown as { recordPreloadError: () => void }).recordPreloadError;
      document.defaultView?.addEventListener("vite:preloadError", () => record());
    });
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === cluster.origin) return route.continue();
      return route.abort();
    });
    context.on("response", (response) => {
      if (response.url().startsWith(`${cluster.origin}/assets/`) && response.status() >= 400)
        assetFailures.push(`${response.status()} ${response.url()}`);
    });
    context.on("requestfailed", (failed) => {
      if (failed.url().startsWith(`${cluster.origin}/assets/`))
        assetFailures.push(`${failed.failure()?.errorText} ${failed.url()}`);
    });

    async function open(digest: string, installClock = false) {
      const page = await context.newPage();
      if (installClock) await page.clock.install();
      const response = await page.goto(`${cluster.origin}/settings/appearance`);
      expect(response?.headers()[RELEASE_HEADER]).toBe(digest);
      await expect(page.locator(`meta[name="${RELEASE_META}"]`)).toHaveAttribute("content", digest);
      await expect(page.locator("#od-settings-language")).toBeEnabled();
      await expect(page.getByRole("heading", { name: "Appearance", exact: true })).toBeVisible();
      await expectLocaleHint(page, "en");
      return page;
    }
    async function switchLocale(
      page: Page,
      key: string,
      locale: string,
      text: string,
      servedBy: string,
    ) {
      const seen = page.waitForResponse(`${cluster.origin}/${key}`);
      await page.locator("#od-settings-language").selectOption(locale);
      const response = await seen;
      expect(response.status()).toBe(200);
      expect(response.headers()[RELEASE_HEADER]).toBe(servedBy);
      expect(response.headers()["server-timing"]).toContain("odAssetArchive");
      await expect(page.getByRole("heading", { name: text, exact: true })).toBeVisible();
    }

    cluster.publish("A");
    await cluster.replace(0, "A");
    await cluster.replace(1, "A");
    cluster.route(undefined);
    const oldTab = await open(a.digest, true);
    const navigations: string[] = [];
    oldTab.on("request", (outgoing) => {
      if (outgoing.isNavigationRequest()) navigations.push(new URL(outgoing.url()).pathname);
    });

    // Stage the candidate graph before serving its first document.
    cluster.publish("B");
    cluster.publish("A");
    cluster.checkVersions();
    await cluster.replace(0, "B");
    cluster.route(0, 1);
    const duringRoll = await open(b.digest);
    const registry = await request.get(`${cluster.origin}/__od/registry`);
    expect(registry.headers()[RELEASE_HEADER]).toBe(b.digest);
    const retainedAssets = await cluster.checkAssets();
    cluster.route(1, 0);
    const secondTab = await open(a.digest);
    await oldTab.bringToFront();
    await switchLocale(oldTab, frA, "fr", "Apparence", b.digest);
    await cluster.checkAssets();
    await oldTab.locator('a[href="/settings/help"]').click();
    await expect(oldTab).toHaveURL(`${cluster.origin}/settings/help`);
    expect(navigations).toEqual([]);

    const refresh = oldTab.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === CAMPAIGNS_PATH &&
        response.headers()[RELEASE_HEADER] === b.digest,
    );
    await cluster.replace(1, "B");
    cluster.route(undefined);
    await oldTab.clock.fastForward(CAMPAIGNS_TTL_MS + 1);
    const changed = await refresh;
    expect(changed.ok()).toBe(true);
    expect(changed.request().headers()[RELEASE_HEADER]).toBe(a.digest);
    expect(changed.headers()[RELEASE_HEADER]).toBe(b.digest);
    expect(await changed.finished()).toBeNull();
    expect(navigations).toEqual([]);

    const navigation = oldTab.waitForResponse(
      (response) =>
        response.request().isNavigationRequest() &&
        new URL(response.url()).pathname === "/settings/appearance",
    );
    await oldTab.locator('a[href="/settings/appearance"]').click();
    const upgraded = await navigation;
    expect(upgraded.headers()[RELEASE_HEADER]).toBe(b.digest);
    expect(navigations).toEqual(["/settings/appearance"]);
    await expect(oldTab.locator(`meta[name="${RELEASE_META}"]`)).toHaveAttribute(
      "content",
      b.digest,
    );
    await expect(oldTab.getByRole("heading", { name: "Apparence B", exact: true })).toBeVisible();
    await expectLocaleHint(oldTab, "fr", frB);
    await oldTab.locator("#od-settings-language").selectOption("en");
    await expect(oldTab.getByRole("heading", { name: "Appearance", exact: true })).toBeVisible();

    await cluster.replace(0, "A");
    cluster.route(1, 0);
    await switchLocale(duringRoll, frB, "fr", "Apparence B", a.digest);
    cluster.route(0, 1);
    const rolledBack = await duringRoll.reload();
    expect(rolledBack?.headers()[RELEASE_HEADER]).toBe(a.digest);
    await expect(duringRoll.getByRole("heading", { name: "Apparence", exact: true })).toBeVisible();
    await expectLocaleHint(duringRoll, "fr", frA);
    await duringRoll.locator("#od-settings-language").selectOption("en");
    await cluster.replace(1, "A");
    cluster.route(undefined);
    await cluster.checkAssets();

    await cluster.replace(0, "B");
    await cluster.replace(1, "B");
    const retiredAssets = cluster.expire("A");
    expect(retiredAssets).toContain(deA);
    cluster.route(undefined);
    const expired = await request.get(`${cluster.origin}/${deA}`);
    expect(expired.status()).toBe(404);
    expect(expired.headers()["cache-control"]).toBe("no-store");
    await cluster.checkAssets(["B"]);
    await expect(secondTab.locator(`meta[name="${RELEASE_META}"]`)).toHaveAttribute(
      "content",
      a.digest,
    );
    const refreshed = await secondTab.reload();
    expect(refreshed?.headers()[RELEASE_HEADER]).toBe(b.digest);
    await expect(secondTab.locator(`meta[name="${RELEASE_META}"]`)).toHaveAttribute(
      "content",
      b.digest,
    );
    await expectLocaleHint(secondTab, "en");
    await secondTab.locator("#od-settings-language").selectOption("de");
    await expect(
      secondTab.getByRole("heading", { name: "Darstellung B", exact: true }),
    ).toBeVisible();

    expect(assetFailures).toEqual([]);
    expect(preloadErrors).toEqual([]);
    const result = {
      releases: [a.digest, b.digest],
      retainedAssets,
      retiredAssets,
      assetFailures,
      preloadErrors,
      expired: deA,
      mismatchRecovery: {
        request: a.digest,
        response: b.digest,
        navigation: upgraded.headers()[RELEASE_HEADER],
      },
    };
    writeFileSync(info.outputPath("release-consistency.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } finally {
    await cluster.close();
  }
});
