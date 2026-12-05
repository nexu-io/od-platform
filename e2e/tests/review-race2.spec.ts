import { expect, test } from "@playwright/test";
import {
  consoleLog,
  expectNotReloaded,
  markPage,
  productRoot,
  sawForeignUrl,
  shellNav,
} from "./helpers.ts";

test("shell clicks and traversals in the same task stay in the same document", async ({ page }) => {
  const log = consoleLog(page);
  await page.goto("/beta");
  await expect(page.getByTestId("beta-title")).toBeVisible();
  for (const name of ["Alpha home", "Beta settings", "Explore", "Beta home", "Alpha home"]) {
    await shellNav(page).getByRole("link", { name, exact: true }).click();
    await page.waitForTimeout(150);
  }
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await markPage(page);
  const loads: string[] = [];
  page.on("load", () => loads.push(page.url()));

  await page.evaluate(async () => {
    const link = (href: string) =>
      document.querySelector<HTMLAnchorElement>(`nav[aria-label="Products"] a[href="${href}"]`)!;
    for (let i = 0; i < 10; i += 1) {
      link("/beta/settings").click();
      history.back();
      link("/alpha").click();
      history.forward();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });
  await page.waitForTimeout(2_000);

  await expectNotReloaded(page);
  expect(loads).toEqual([]);
  await expect(productRoot(page)).toHaveCount(1);
  await expect(productRoot(page)).toHaveAttribute(
    "data-od-product",
    new URL(page.url()).pathname.split("/")[1]!,
  );
  expect(log.filter(sawForeignUrl)).toEqual([]);
});
