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

for (const preference of [
  { name: "od.shell.v1.theme", value: '{"theme":"light"}' },
  { name: "hf-studio-ui-preferences", value: '{"theme":"system"}' },
]) {
  test(`uses ${preference.name} before the app scripts load`, async ({ browser, baseURL }) => {
    if (!baseURL) throw new Error("missing shell base URL");
    const context = await browser.newContext({
      baseURL,
      colorScheme: "light",
      storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [preference] }] },
    });
    try {
      const page = await context.newPage();
      await page.route("**/*", async (route) => {
        if (route.request().resourceType() === "script") await route.abort();
        else await route.continue();
      });
      await page.goto("/alpha");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute("content", "light");
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#f4f4f4");
      expect((await context.storageState()).origins[0]?.localStorage).toEqual([preference]);
    } finally {
      await context.close();
    }
  });
}

test("the migrated system theme follows media changes and updates the inherited aliases", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("missing shell base URL");
  const saved = { theme: "system", embeddedTheme: "dark", sidebarWidth: 240 };
  const context = await browser.newContext({
    baseURL,
    colorScheme: "light",
    storageState: {
      cookies: [],
      origins: [
        {
          origin: baseURL,
          localStorage: [{ name: "hf-studio-ui-preferences", value: JSON.stringify(saved) }],
        },
      ],
    },
  });
  const page = await context.newPage();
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
  const { origins } = await context.storageState();
  expect(origins[0]?.localStorage).toEqual(
    expect.arrayContaining([
      {
        name: "od.shell.v1.theme",
        value: JSON.stringify({ theme: "system", embeddedTheme: "dark" }),
      },
      { name: "hf-studio-ui-preferences", value: JSON.stringify(saved) },
    ]),
  );
  await context.close();
});
