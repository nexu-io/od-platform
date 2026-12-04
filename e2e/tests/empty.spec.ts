import { expect, test } from "@playwright/test";
import { consoleLog } from "./helpers.ts";

// The shell built with no products, behind the repository's registry (no product enabled).
test("the shell starts with an empty registry", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await expect(page).toHaveTitle("OpenDesign");
  await expect(page.getByRole("navigation", { name: "Products" }).locator("section")).toHaveCount(
    0,
  );
  // home is /motion/explore, but Motion is not enabled: no redirect into it.
  expect(new URL(page.url()).pathname).toBe("/");
  await page.goto("/motion/explore");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await page.goto("/editor/p_1");
  await expect(page.getByTestId("not-found")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a production build says nothing about a back or forward it cannot place", async ({
  page,
}) => {
  // No diagnostics and no warning yet (contract §1.2); B2b reports it through tracking@1.
  const log = consoleLog(page);
  await page.goto("/");
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await page.evaluate(() => history.pushState(null, "", "/plain"));
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/plain$/);
  expect(await page.evaluate(() => "odShellDiagnostics" in window)).toBe(false);
  expect(log.filter((line) => line.includes("[od-shell]"))).toEqual([]);
});
