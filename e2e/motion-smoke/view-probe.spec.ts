import { expect, test } from "@playwright/test";
import { expectNotReloaded, markPage, openHeaderSettings } from "../tests/helpers.ts";
import { motionSmoke } from "../env.ts";
import { readView, viewAttributes } from "../view-probe.ts";

test.skip(Boolean(motionSmoke.baseURL), "The probe tests use local mock data only");
const projectId = motionSmoke.mockProjectId;

test("Motion reports the actual resolved editor and its home views", async ({ page }) => {
  test.skip(!motionSmoke.viewProbe, "Requires a shell built with VITE_OD_VIEW_PROBE=1");
  test.setTimeout(75_000);
  await page.goto(`/motion/editor/${projectId}`);
  await expect(page.getByTestId("header-export")).toBeVisible();
  await expect
    .poll(() => readView(page))
    .toEqual({
      product: "motion",
      route: "editor",
      params: { projectId },
    });
  await expect(page.locator("[data-od-preparing]")).toHaveCount(0);
  await page.goto("/motion");
  await expect.poll(() => readView(page)).toEqual({ product: "motion", route: "home", params: {} });
  await page.goto("/");
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "motion", route: "explore", params: {} });
  await page.goto("/motion/mcp-setup");
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "motion", route: "settings", params: { section: "mcp" } });
  await page.goto("/?page=settings&section=general");
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "shell", route: "settings", params: { section: "appearance" } });
  await page.goto("/motion/editor/p_42");
  await expect
    .poll(() => readView(page))
    .toMatchObject({
      product: "motion",
      route: "editor-error",
      params: { projectId: "p_42" },
    });
});

test("Motion reports SPA views while preserving the same document", async ({ page }) => {
  test.skip(!motionSmoke.viewProbe, "Requires a shell built with VITE_OD_VIEW_PROBE=1");
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/motion/editor/${projectId}`);
  const editorView = { product: "motion", route: "editor", params: { projectId } };
  await expect.poll(() => readView(page), { timeout: 20_000 }).toEqual(editorView);
  await markPage(page);
  const nav = page.getByRole("navigation", { name: "Creative studio" });
  await nav.getByRole("button", { name: "Motion Studio", exact: true }).click();
  await expect.poll(() => readView(page)).toEqual({ product: "motion", route: "home", params: {} });
  await page.getByRole("button", { name: "Open Motion Editor", exact: true }).click();
  await expect.poll(() => readView(page), { timeout: 20_000 }).toEqual(editorView);
  await nav.getByRole("button", { name: "Explore", exact: true }).click();
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "motion", route: "explore", params: {} });

  await openHeaderSettings(page);
  await page.getByRole("link", { name: "Appearance", exact: true }).click();
  await expect
    .poll(() => readView(page))
    .toEqual({
      product: "shell",
      route: "settings",
      params: { section: "appearance" },
    });
  await page.goBack();
  await page.goBack();
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "motion", route: "explore", params: {} });
  await expectNotReloaded(page);
});

test("Motion composition keeps the production probe disabled", async ({ page }) => {
  test.skip(motionSmoke.viewProbe);
  await page.goto(`/motion/editor/${projectId}?viewProbe=1`);
  await expect(page.getByTestId("header-export")).toBeVisible();
  expect(await viewAttributes(page)).toEqual({});
  await page.goto("/settings/appearance?viewProbe=1");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  expect(await viewAttributes(page)).toEqual({});
});
