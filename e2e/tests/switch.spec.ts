import { expect, test } from "@playwright/test";
import {
  consoleLog,
  expectCleanUnmounts,
  expectNotReloaded,
  liveMounts,
  markPage,
  popstateListeners,
  productRoot,
  sawForeignUrl,
  shellEvents,
  shellNav,
} from "./helpers.ts";

test("switching products leaves no nodes, subscriptions or listeners behind", async ({ page }) => {
  const log = consoleLog(page);
  await page.goto("/beta");
  await expect(page.getByTestId("beta-title")).toBeVisible();
  const baseline = await popstateListeners(page);
  const nav = shellNav(page);

  for (let round = 0; round < 3; round += 1) {
    await nav.getByRole("link", { name: "Explore" }).click();
    await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
    // Alpha's portal is inside its mount element, as the contract asks (§4, rule 5).
    await expect(productRoot(page, "alpha").getByTestId("alpha-portal")).toHaveCount(1);
    await nav.getByRole("link", { name: "Beta home" }).click();
    await expect(page.getByTestId("beta-title")).toHaveText("Beta home");
    await expect(productRoot(page)).toHaveCount(1);
    await expect(page.getByTestId("alpha-portal")).toHaveCount(0);
  }
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 0, beta: 1 });
  await expectCleanUnmounts(page);
  // Each product router disposed its popstate listener: the count is back where it was.
  expect(await popstateListeners(page)).toBe(baseline);
  expect(log.filter(sawForeignUrl)).toEqual([]);
});

test("a node a product put outside its mount element goes with its unmount()", async ({ page }) => {
  // Counter-example: stray breaks the contract on purpose (§4, rule 5) and puts a toast into
  // document.body. The shell cannot see nodes outside the mount element, so only stray's
  // unmount() removes it: this checks that the shell calls unmount() when the product goes.
  await page.goto("/stray");
  const nav = shellNav(page);
  const toast = page.getByTestId("stray-toast");
  for (let round = 0; round < 3; round += 1) {
    await expect(page.getByTestId("stray-title")).toBeVisible();
    await expect(toast).toHaveCount(1);
    await expect(productRoot(page, "stray").getByTestId("stray-toast")).toHaveCount(0);
    await nav.getByRole("link", { name: "Beta home" }).click();
    await expect(page.getByTestId("beta-title")).toHaveText("Beta home");
    await expect(toast).toHaveCount(0);
    await nav.getByRole("link", { name: "Stray home" }).click();
  }
  await expect(toast).toHaveCount(1);
  await expect.poll(() => liveMounts(page)).toMatchObject({ stray: 1, beta: 0 });
  await expectCleanUnmounts(page);
});

test("leaving while mount() is still running unmounts the product when it arrives", async ({
  page,
}) => {
  const log = consoleLog(page);
  await page.goto("/alpha?mountDelay=1000");
  await expect
    .poll(async () => (await shellEvents(page)).some((e) => e.product === "alpha"))
    .toBe(true);
  await shellNav(page).getByRole("link", { name: "Beta settings" }).click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");

  // Alpha's mount() resolves a second later, into an element that is gone, and is unmounted.
  await expect
    .poll(() => log.filter((line) => /^\[alpha\] (un)?mounted$/.test(line)))
    .toContain("[alpha] unmounted");
  const alphaLines = log.filter((line) => /^\[alpha\] (un)?mounted$/.test(line));
  expect(alphaLines.at(-1)).toBe("[alpha] unmounted");
  await expect(productRoot(page, "alpha")).toHaveCount(0);
  await expect(page.getByTestId("alpha-portal")).toHaveCount(0);
  await expect(page.getByTestId("alpha-title")).toHaveCount(0);
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 0, beta: 1 });
  await expectCleanUnmounts(page);
});

test("quick switches back and forth end with one mounted product", async ({ page }) => {
  const log = consoleLog(page);
  await page.goto("/beta");
  await expect(page.getByTestId("beta-title")).toBeVisible();
  const nav = shellNav(page);
  for (let index = 0; index < 5; index += 1) {
    await nav.getByRole("link", { name: "Alpha home" }).click();
    await nav.getByRole("link", { name: "Beta home" }).click();
  }
  await nav.getByRole("link", { name: "Explore" }).click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(productRoot(page)).toHaveCount(1);
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 1, beta: 0 });
  await expectCleanUnmounts(page);
  expect(log.filter(sawForeignUrl)).toEqual([]);
});

test("back waits for a pending mount to dispose before leaving its URL", async ({ page }) => {
  const log = consoleLog(page);
  await page.clock.install();
  await page.goto("/beta");
  await expect(page.getByTestId("beta-title")).toBeVisible();
  await markPage(page);
  await page.getByRole("button", { name: "Open Alpha with a delayed mount" }).click();
  await expect(productRoot(page, "alpha")).toHaveCount(1);
  expect(
    (await shellEvents(page)).some(
      (event) => event.product === "alpha" && event.type === "mounted",
    ),
  ).toBe(false);

  await page.goBack({ waitUntil: "commit" });
  await expect(productRoot(page, "alpha")).toHaveCount(0);
  await expect(page).toHaveURL(/\/alpha\?mountDelay=5000$/);
  await page.clock.fastForward(5_000);

  await expect(page.getByTestId("beta-title")).toBeVisible();
  await expect(page).toHaveURL(/\/beta$/);
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 0, beta: 1 });
  await expectNotReloaded(page);
  await expectCleanUnmounts(page);
  expect(log.filter(sawForeignUrl)).toEqual([]);
});
