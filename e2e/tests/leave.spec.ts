import { LEAVE_GUARD_TIMEOUT_MS } from "@opendesignai/contracts";
import { expect, test, type Page } from "@playwright/test";
import {
  consoleLog,
  expectCleanUnmounts,
  expectNotReloaded,
  forbidDialogs,
  markPage,
  productRoot,
  sawForeignUrl,
  shellNav,
} from "./helpers.ts";

/** Opens alpha's editor from beta, so that "back" leads out of alpha, and leaves a draft. */
async function dirtyEditor(page: Page, { flushOnLeave }: { flushOnLeave: boolean }) {
  await page.clock.install();
  await page.goto("/beta");
  await expect(page.getByTestId("beta-title")).toHaveText("Beta home");
  await shellNav(page).getByRole("link", { name: "Editor" }).click();
  await expect(page.getByRole("heading", { name: "Alpha editor" })).toBeVisible();
  if (!flushOnLeave) await page.getByLabel("Save when the shell asks to leave").uncheck();
  await page.getByLabel("Draft").fill("unsaved words");
  await expect(page.getByTestId("alpha-dirty")).toHaveText("unsaved · guarded");
  await markPage(page);
}

test("a failed chunk reload prompts before leaving a draft and offers a manual refresh", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "preview", "Vite emits preload errors in the built shell");
  await page.route(/\/assets\/zh-CN-[\w-]+\.js$/, (route) => route.fulfill({ status: 404 }));
  await dirtyEditor(page, { flushOnLeave: false });
  const dialog = page.waitForEvent("dialog").then(async (prompt) => {
    const type = prompt.type();
    await prompt.dismiss();
    return type;
  });
  await page.getByRole("button", { name: "Switch editor language" }).click();
  expect(await dialog).toBe("beforeunload");
  await expectNotReloaded(page);
  await expect(page.getByLabel("Draft")).toHaveValue("unsaved words");
  await expect(page.getByRole("alert").getByRole("button", { name: "Refresh" })).toBeVisible();
});

test("a product that saves when asked to leave is left without a question", async ({ page }) => {
  forbidDialogs(page);
  const log = consoleLog(page);
  await dirtyEditor(page, { flushOnLeave: true });
  await shellNav(page).getByRole("link", { name: "Beta settings" }).click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  expect(log).toContain("[alpha] leaveRequested navigate");
  await expect(productRoot(page, "alpha")).toHaveCount(0);
  await expectNotReloaded(page);
  await expectCleanUnmounts(page);
});

test("the SDK confirms a new leave and rejects the editor's expired request", async ({ page }) => {
  forbidDialogs(page);
  const log = consoleLog(page);
  await dirtyEditor(page, { flushOnLeave: false });
  const link = shellNav(page).getByRole("link", { name: "Beta settings" });
  const dialog = page.getByRole("dialog", { name: "Leave this page?" });

  await link.click();
  await expect.poll(() => log).toContain("[alpha] leaveRequested navigate");
  await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/alpha\/editor$/);

  await page.getByLabel("Save when the shell asks to leave").check();
  await link.click();
  await expect.poll(() => log).toContain("[alpha] expired leave request CONFLICT");
  await expect.poll(() => log).toContain("[alpha] confirmed leave");
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  await expect(productRoot(page, "alpha")).toHaveCount(0);
  await expectNotReloaded(page);
  await expectCleanUnmounts(page);
});

test("a guard still set after the timeout asks the user: cancel stays, confirm leaves", async ({
  page,
}) => {
  await dirtyEditor(page, { flushOnLeave: false });
  forbidDialogs(page);
  const link = shellNav(page).getByRole("link", { name: "Beta settings" });
  const dialog = page.getByRole("dialog", { name: "Leave this page?" });

  await link.click();
  await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS - 1_000);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Alpha editor" })).toBeVisible();
  await page.clock.fastForward(1_000);
  await expect(dialog).toContainText("Alpha has unsaved changes.");
  await expect(dialog.getByRole("button", { name: "Stay" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/alpha\/editor$/);
  await expect(page.getByLabel("Draft")).toHaveValue("unsaved words");

  await link.click();
  await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS);
  await dialog.getByRole("button", { name: "Leave", exact: true }).click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  await expectNotReloaded(page);
  await expectCleanUnmounts(page);
});

test("back out of a guarded product asks too; cancel keeps the product as it was", async ({
  page,
}) => {
  const log = consoleLog(page);
  await dirtyEditor(page, { flushOnLeave: false });

  forbidDialogs(page);
  const dialog = page.getByRole("dialog", { name: "Leave this page?" });
  await page.goBack({ waitUntil: "commit" });
  await expect
    .poll(() => log.filter((line) => line === "[alpha] leaveRequested navigate").length)
    .toBe(1);
  await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS);
  await expect(dialog).toBeVisible();
  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(/\/alpha\/editor$/);
  await dialog.getByRole("button", { name: "Stay" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/alpha\/editor$/);
  await expect(page.getByLabel("Draft")).toHaveValue("unsaved words");
  await expect(shellNav(page).getByRole("link", { name: "Editor" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await page.goBack({ waitUntil: "commit" });
  await expect
    .poll(() => log.filter((line) => line === "[alpha] leaveRequested navigate").length)
    .toBe(2);
  await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS);
  await dialog.getByRole("button", { name: "Leave", exact: true }).click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta home");
  await expect(page).toHaveURL(/\/beta$/);
  await expect(productRoot(page, "alpha")).toHaveCount(0);

  // Forward returns to a fresh editor.
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Alpha editor" })).toBeVisible();
  await expect(page.getByLabel("Draft")).toHaveValue("");
  await expectNotReloaded(page);
  await expectCleanUnmounts(page);
  expect(log.filter(sawForeignUrl)).toEqual([]);
});

test("the product's own blocker guards its pages, against the shell's navigation too", async ({
  page,
}) => {
  forbidDialogs(page);
  await dirtyEditor(page, { flushOnLeave: true });
  const discard = page.getByRole("dialog", { name: "Discard changes?" });

  // A link inside the product: the product's router blocks the push.
  await page
    .getByRole("navigation", { name: "Alpha" })
    .getByRole("link", { name: "Explore" })
    .click();
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Stay" }).click();
  await expect(page).toHaveURL(/\/alpha\/editor$/);

  // The shell's navigation into the product: a push plus a popstate, which the product's
  // blocker undoes with history.go(-1).
  await shellNav(page).getByRole("link", { name: "Explore" }).click();
  await expect(discard).toBeVisible();
  await expect(page).toHaveURL(/\/alpha\/editor$/);
  await discard.getByRole("button", { name: "Stay" }).click();
  await expect(page.getByLabel("Draft")).toHaveValue("unsaved words");
  await expect(shellNav(page).getByRole("link", { name: "Editor" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await shellNav(page).getByRole("link", { name: "Explore" }).click();
  await discard.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(page).toHaveURL(/\/alpha\/explore$/);
  await expect(shellNav(page).getByRole("link", { name: "Explore" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expectNotReloaded(page);
});
