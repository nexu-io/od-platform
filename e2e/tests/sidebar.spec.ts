import { LEAVE_GUARD_TIMEOUT_MS } from "@opendesignai/contracts";
import { expect, test, type Page } from "@playwright/test";

async function enable(page: Page) {
  await page.route("**/__od/registry", async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      json: {
        ...(await res.json()),
        sidebar: {
          frames: ["alpha"],
          items: {
            create: "/alpha/editor",
            explore: "/alpha/explore",
            gameStudio: "/beta",
            motionStudio: "/hidden",
            designStudio: "/alpha",
            image: "/beta/image",
            video: "/beta/video",
          },
          tasks: true,
        },
      },
    });
  });
}

test("sidebar is off by default for Game and Motion", async ({ page }) => {
  for (const path of ["/studios/game", "/motion/explore"]) {
    await page.goto(path);
    await expect(page.locator(".od-frame__header")).toBeVisible();
    await expect(page.locator(".od-side, .od-side-bar")).toHaveCount(0);
  }
});

test("sidebar filters disabled products and restores desktop collapse", async ({ page }) => {
  await enable(page);
  await page.goto("/alpha/explore");
  const side = page.locator(".od-side");
  await expect(page.locator(".od-product-root")).toHaveAttribute("data-od-site-sidebar", "true");
  await expect(side).toHaveCSS("width", "232px");
  await expect(side.locator('[aria-current="page"]')).toHaveText("Explore inspiration");
  await expect(side.getByText("Motion Studio")).toHaveCount(0);
  await expect(side.getByText("HOT")).toBeVisible();
  await expect(side.getByText("Nano Banana 3")).toBeVisible();
  await expect(side.getByText("HappyWan")).toBeVisible();
  const body = page.locator(".od-frame__main");
  const full = page.viewportSize()!.width;
  await expect(body).toHaveCSS("width", full - 232 + "px");
  await side.getByLabel("Collapse sidebar").click();
  await expect(body).toHaveCSS("width", full + "px");
  await page.reload();
  await page.getByLabel("Open sidebar").click();
  await side.getByLabel("Search menus and tasks").click();
  const search = page.getByRole("dialog", { name: "Search menus and tasks" });
  await search.getByRole("searchbox").fill("game");
  await search.getByRole("link").click();
  await expect(page.getByTestId("beta-title")).toBeVisible();
  await expect(page.locator("[data-od-site-sidebar]")).toHaveCount(0);
  await expect(page.locator(".od-frame__header")).toBeVisible();
});

test("sidebar navigation respects an editor leave guard", async ({ page }) => {
  await enable(page);
  await page.clock.install();
  await page.goto("/alpha/editor");
  await page.getByLabel("Save when the shell asks to leave").uncheck();
  await page.getByLabel("Draft").fill("kept");
  await expect(page.getByTestId("alpha-dirty")).toHaveText("unsaved · guarded");
  const game = page.locator(".od-side").getByRole("link", { name: /Game Studio/ });
  await game.click();
  await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS);
  await page.getByRole("button", { name: "Stay", exact: true }).click();
  await expect(page.getByLabel("Draft")).toHaveValue("kept");
  await page.getByLabel("Save when the shell asks to leave").check();
  await game.click();
  await expect(page.getByTestId("beta-title")).toBeVisible();
});

test("sidebar narrow drawer expands studios, closes on Escape and changes language", async ({
  page,
}) => {
  await enable(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/alpha/explore");
  const open = page.getByLabel("Open sidebar");
  const main = page.locator(".od-frame__main");
  await expect(main).toHaveCSS("width", "390px");
  await open.click();
  await expect(main).toHaveCSS("width", "390px");
  const drawer = page.getByRole("dialog", { name: "Application navigation" });
  await drawer.getByRole("button", { name: "Studios", exact: true }).click();
  await expect(drawer.getByText("Game Studio")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await drawer.getByRole("button", { name: "Account menu" }).click();
  await drawer.getByRole("button", { name: /Language/ }).click();
  await drawer.locator('button[lang="zh-CN"]').click();
  await expect(drawer.locator(".od-side-designStudio")).toHaveCount(0);
  await expect(page.locator(".od-side-drawer .od-side-gameStudio")).toContainText("游戏工作室");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".od-side-explore").first()).toHaveText("灵感探索");
});

test("local Apps destinations run the leave guard and never accept an arbitrary site path", async ({
  page,
}) => {
  await page.route("**/__od/registry", async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      json: {
        ...(await res.json()),
        sidebar: {
          frames: ["alpha"],
          appsLinks: true,
          items: { create: "/agent", library: "/untrusted", image: "/create/text-to-image" },
        },
      },
    });
  });
  await page.goto("/alpha/editor");
  const side = page.locator(".od-side");
  await expect(side.locator(".od-side-library")).toHaveCount(0);
  await page.getByLabel("Draft").fill("kept");
  await expect(page.getByTestId("alpha-dirty")).toHaveText("unsaved · guarded");
  await page.evaluate(() =>
    history.pushState(history.state, "", "/alpha/create/image-edit?model=local-only"),
  );
  const image = side.locator(".od-side-image");
  const destination = "https://apps.open-design.ai/create/image-edit?entry=workspace";
  await expect(image).toHaveAttribute("href", destination);
  const referrers: string[] = [];
  await page.context().route("https://apps.open-design.ai/**", async (route) => {
    if (route.request().isNavigationRequest())
      referrers.push(route.request().headers().referer ?? "");
    await route.fulfill({ contentType: "text/html", body: "<main>Apps fixture</main>" });
  });
  const popup = page.context().waitForEvent("page", { timeout: 5000 });
  await image.click({ modifiers: ["ControlOrMeta"] });
  const opened = await popup;
  await expect(opened).toHaveURL(destination);
  await opened.close();
  await expect(page.getByLabel("Draft")).toHaveValue("kept");
  await image.click();
  await expect(page).toHaveURL(destination);
  await expect(page.getByRole("main")).toHaveText("Apps fixture");
  expect(referrers).toEqual(["", ""]);
});

test("sidebar restores focus after programmatic navigation, Back and Forward", async ({ page }) => {
  await enable(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/alpha/explore");
  const open = page.getByLabel("Open sidebar");
  const drawer = page.locator(".od-side-drawer");
  for (const navigate of [
    () => page.evaluate(() => history.pushState(history.state, "", "?scene=image")),
    () => page.goBack(),
    () => page.goForward(),
    () => page.evaluate(() => history.replaceState(history.state, "", "#details")),
  ]) {
    await open.click();
    await expect(drawer).toBeVisible();
    await navigate();
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();
  }
});
