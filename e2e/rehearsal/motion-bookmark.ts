import { expect, type Page } from "@playwright/test";

const bookmarks = {
  explore: "/explore",
  models: "/models",
  shorts: "/studios/shorts",
};

export async function checkMotionBookmark(
  page: Page,
  baseURL: string,
  name: keyof typeof bookmarks,
  digest: string,
  checkDocument: (path: string) => Promise<unknown>,
) {
  const path = bookmarks[name] + "?t=1&t=2&next=%2F";
  const bookmark = path + "#bookmark";
  let stage = "document-digest";
  try {
    await checkDocument(path);
    stage = "navigation-commit";
    const response = await page.goto(bookmark);
    expect(response?.status()).toBe(200);
    stage = "canonical-url";
    await expect(page).toHaveURL(new URL("/motion" + bookmark, baseURL).href);
    stage = "visible-frame";
    await expect(page.locator(".od-frame")).toBeVisible();
    stage = "document-digest";
    expect(response?.headers()["x-od-release"]).toBe(digest);
    await expect(page.locator('meta[name="od-release"]')).toHaveAttribute("content", digest);
    stage = "fixture-isolation";
    expect(await page.getByTestId("game-test-fixture").count()).toBe(0);
  } catch {
    throw new Error(`Motion bookmark ${name} failed at ${stage}`);
  }
}
