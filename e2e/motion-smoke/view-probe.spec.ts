import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { readView, viewAttributes } from "../view-probe.ts";

test.skip(Boolean(motionSmoke.baseURL), "The probe tests use local mock data only");
const projectId = motionSmoke.mockProjectId;

test("Motion reports the actual resolved editor and its home views", async ({ page }) => {
  test.skip(!motionSmoke.viewProbe, "Requires a shell built with VITE_OD_VIEW_PROBE=1");
  await page.goto(`/motion/editor/${projectId}`);
  await expect(page.getByTestId("header-export")).toBeVisible();
  await expect
    .poll(() => readView(page))
    .toEqual({
      product: "motion",
      route: "editor",
      params: { projectId },
    });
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

test("Motion composition keeps the production probe disabled", async ({ page }) => {
  test.skip(motionSmoke.viewProbe);
  await page.goto(`/motion/editor/${projectId}?viewProbe=1`);
  await expect(page.getByTestId("header-export")).toBeVisible();
  expect(await viewAttributes(page)).toEqual({});
  await page.goto("/settings/appearance?viewProbe=1");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  expect(await viewAttributes(page)).toEqual({});
});
