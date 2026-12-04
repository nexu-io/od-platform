import { expect, test } from "@playwright/test";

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
