import { expect, test } from "@playwright/test";
import { expectNotReloaded, markPage, shellNav } from "./helpers.ts";

test("the shell switches products and follows the configured Pricing link", async ({ page }) => {
  await page.route("**/__od/registry", async (route) => {
    const response = await route.fetch();
    const registry = (await response.json()) as { links: Record<string, string> };
    await route.fulfill({
      response,
      json: { ...registry, links: { ...registry.links, pricing: "/beta/settings" } },
    });
  });

  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await markPage(page);
  const switcher = page.getByRole("combobox", { name: "Switch product" });
  const account = page.getByRole("button", { name: "Account" });
  await expect(switcher).toHaveValue("/alpha");
  await expect(switcher.getByRole("option", { name: "Hidden" })).toHaveCount(0);
  await expect(account).toBeDisabled();
  await expect(account).toHaveAttribute("data-od-status", "degraded");

  await switcher.selectOption({ label: "Beta" });
  await expect(page.getByTestId("beta-title")).toHaveText("Beta home");
  const pricing = page.getByRole("link", { name: "Pricing", exact: true });
  await expect(pricing).toHaveAttribute("href", "/beta/settings");
  await pricing.click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  await expect(shellNav(page).getByRole("link", { name: "Beta settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" }).locator("[aria-current=page]"),
  ).toHaveText("Beta settings");
  await expectNotReloaded(page);
});

test("an unknown shell URL shows a 404 with a link back to the registry home", async ({ page }) => {
  await page.goto("/missing-page");
  const notFound = page.getByTestId("not-found");
  await expect(notFound.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page).toHaveURL(/\/missing-page$/);
  await markPage(page);
  await notFound.getByRole("link", { name: "Back to OpenDesign" }).click();
  await expect(page).toHaveURL(/\/alpha\/explore$/);
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expectNotReloaded(page);
});
