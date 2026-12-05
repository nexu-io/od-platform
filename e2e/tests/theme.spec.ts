import { expect, test } from "@playwright/test";

test("the web shell defaults to dark even on a light system", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-od-ui", "");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#0c0d0e");
});

test("the migrated system theme follows media changes and updates the inherited aliases", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    localStorage.setItem(
      "hf-studio-ui-preferences",
      JSON.stringify({ theme: "system", embeddedTheme: "dark", sidebarWidth: 240 }),
    );
  });
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveCSS("color-scheme", "light");
  await expect(root).not.toHaveAttribute("data-theme-preference");
  const meta = page.locator('meta[name="theme-color"]');
  await expect(meta).toHaveAttribute("content", "#f4f4f4");

  const readColors = () =>
    page.getByTestId("alpha-title").evaluate((el) => {
      const style = getComputedStyle(el);
      return [
        style.getPropertyValue("--od-accent").trim(),
        style.getPropertyValue("--motion-accent").trim(),
      ];
    });
  const [light, lightAlias] = await readColors();
  expect(light).toBeTruthy();
  expect(lightAlias).toBe(light);

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await expect(meta).toHaveAttribute("content", "#0c0d0e");
  const [dark, darkAlias] = await readColors();
  expect(dark).toBeTruthy();
  expect(dark).not.toBe(light);
  expect(darkAlias).toBe(dark);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("od.shell.v1.theme")!))).toEqual(
    {
      theme: "system",
      embeddedTheme: "dark",
    },
  );
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("hf-studio-ui-preferences")!)),
  ).toEqual({ theme: "system", embeddedTheme: "dark", sidebarWidth: 240 });
});
