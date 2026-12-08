import { expect, test } from "@playwright/test";
import { shellNav } from "./helpers.ts";
import { readView, viewAttributes } from "../view-probe.ts";

test("view probe reports committed product routes and clears when switching", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "dev");
  await page.goto("/alpha/editor/p_42");
  await expect
    .poll(() => readView(page))
    .toEqual({
      product: "alpha",
      route: "editor",
      params: { projectId: "p_42" },
    });
  await shellNav(page).getByRole("link", { name: "Beta home" }).click();
  await expect(page.getByTestId("beta-title")).toBeVisible();
  await expect.poll(() => viewAttributes(page)).toEqual({});
  await shellNav(page).getByRole("link", { name: "Alpha home" }).click();
  await expect.poll(() => readView(page)).toEqual({ product: "alpha", route: "home", params: {} });
});

test("ordinary production builds have no probe even with an opt-in query", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "preview");
  await page.goto("/alpha/editor/p_42?viewProbe=1&odViewProbe=1");
  await expect(page.getByRole("heading", { name: "Alpha editor" })).toBeVisible();
  expect(await viewAttributes(page)).toEqual({});
  await page.goto("/settings/appearance?viewProbe=1");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  expect(await viewAttributes(page)).toEqual({});
});

test("an enabled probe reports the empty registry home", async ({ page }, info) => {
  test.skip(info.project.name !== "dev");
  await page.route("**/__od/registry", (route) => route.fulfill({ json: { products: [] } }));
  await page.goto("/");
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await expect.poll(() => readView(page)).toEqual({ product: "shell", route: "home", params: {} });
});

test("an enabled probe reports the shell not-found fallback", async ({ page }, info) => {
  test.skip(info.project.name !== "dev");
  await page.goto("/unknown-view-probe-route");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "shell", route: "not-found", params: {} });
});
