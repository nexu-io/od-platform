import { expect, type Page, type Request } from "@playwright/test";

import { GAME_FIXTURE_MODULE } from "../../registry/game-fixture.ts";

const bookmarks = {
  explore: "/explore",
  models: "/models/opendesign%3Aelevenlabs-v3",
  missingModel: "/models",
  missingHub: "/model-hub",
  brandKit: "/brand-kit",
  settingsBrandKit: "/settings/brand-kit",
  shorts: "/studios/shorts",
};

export async function checkMotionBookmark(
  page: Page,
  baseURL: string,
  name: keyof typeof bookmarks,
  digest: string,
  checkDocument: (path: string) => Promise<unknown>,
) {
  const query = "?t=1&t=2&next=%2F";
  const path = bookmarks[name] + query;
  const fragment = "#bookmark";
  const missing = name === "missingModel" || name === "missingHub";
  const brand = name === "brandKit" || name === "settingsBrandKit";
  const destination = missing ? "/404" : brand ? "/explore" : bookmarks[name];
  const expected = new URL("/motion" + destination + query + fragment, baseURL).href;
  let stage = "document-preflight";
  let fixtureRequested = false;
  const observe = (request: Request) => {
    if (new URL(request.url()).pathname === GAME_FIXTURE_MODULE) fixtureRequested = true;
  };
  try {
    await checkDocument(path);
    stage = "navigation-commit";
    page.on("request", observe);
    const response = await page.goto(path + fragment, { timeout: 35_000 });
    expect(response?.status()).toBe(200);
    stage = "canonical-url";
    if (name !== "models")
      await expect(page).toHaveURL(expected, { timeout: missing || brand ? 35_000 : 5_000 });
    stage = "visible-frame";
    await expect(page.locator(".od-frame")).toBeVisible();
    stage = "mounted-view";
    if (name === "models") {
      await expect(
        page.locator(".om-discovery-heading p").filter({ hasText: "elevenlabs-v3" }),
      ).toBeVisible({ timeout: 35_000 });
    } else if (missing) {
      await expect(page.locator(".om-not-found-code")).toHaveText("404");
    } else if (brand) {
      await expect(page.locator(".om-explore")).toBeVisible();
    }
    stage = "mounted-url";
    expect(page.url()).toBe(expected);
    stage = "document-digest";
    expect(response?.headers()["x-od-release"]).toBe(digest);
    await expect(page.locator('meta[name="od-release"]')).toHaveAttribute("content", digest);
    stage = "fixture-isolation";
    expect(await page.getByTestId("game-test-fixture").count()).toBe(0);
    expect(fixtureRequested).toBe(false);
  } catch {
    throw new Error(`Motion bookmark ${name} failed at ${stage}`);
  } finally {
    page.off("request", observe);
  }
}
