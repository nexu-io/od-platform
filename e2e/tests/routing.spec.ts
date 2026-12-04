import { expect, test, type Page, type Request } from "@playwright/test";
import {
  consoleLog,
  expectCleanUnmounts,
  expectNotReloaded,
  markPage,
  productRoot,
  sawForeignUrl,
  shellEvents,
  shellNav,
} from "./helpers.ts";

const starts = async (page: Page, product: string) =>
  (await shellEvents(page)).filter((e) => e.type === "mount-start" && e.product === product).length;

test("navigation inside a product stays in its router, and the shell's navigation follows", async ({
  page,
}) => {
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await markPage(page);
  const mounts = await starts(page, "alpha");
  const alphaNav = page.getByRole("navigation", { name: "Alpha" });

  await alphaNav.getByRole("link", { name: "Explore" }).click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(page).toHaveURL(/\/alpha\/explore$/);
  // The shell's router did not see that push; its navigation reads the URL from the coordinator.
  await expect(shellNav(page).getByRole("link", { name: "Explore" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(shellNav(page).getByRole("link", { name: "Alpha home" })).not.toHaveAttribute(
    "aria-current",
  );

  await page.getByRole("link", { name: "quasar" }).click();
  await expect(page.getByRole("heading", { name: "Alpha item quasar" })).toBeVisible();
  await expect(page).toHaveTitle("Alpha · quasar");
  expect(await starts(page, "alpha")).toBe(mounts);
  await expectNotReloaded(page);
});

test("the shell's navigation reaches a product's sub-paths without remounting it", async ({
  page,
}) => {
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await markPage(page);
  const mounts = await starts(page, "alpha");

  await shellNav(page).getByRole("link", { name: "Explore" }).click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(page).toHaveURL(/\/alpha\/explore$/);
  await shellNav(page).getByRole("link", { name: "Editor" }).click();
  await expect(page.getByRole("heading", { name: "Alpha editor" })).toBeVisible();
  // Back in the product's router, after a shell push into it.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  // Same page as the shell's current entry: still a push, and the product follows.
  await shellNav(page).getByRole("link", { name: "Alpha home" }).click();
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();

  expect(await starts(page, "alpha")).toBe(mounts);
  await expectNotReloaded(page);
});

test("back and forward move through both products and both routers", async ({ page }) => {
  const log = consoleLog(page);
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await markPage(page);
  const alphaNav = page.getByRole("navigation", { name: "Alpha" });
  await alphaNav.getByRole("link", { name: "Explore" }).click();
  await page.getByRole("link", { name: "comet" }).click();
  await expect(page.getByRole("heading", { name: "Alpha item comet" })).toBeVisible();
  await shellNav(page).getByRole("link", { name: "Beta settings" }).click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");

  const steps: [() => Promise<unknown>, RegExp, () => Promise<void>][] = [
    [
      () => page.goBack(),
      /\/alpha\/explore\/comet$/,
      () => expect(page.getByRole("heading", { name: "Alpha item comet" })).toBeVisible(),
    ],
    [
      () => page.goBack(),
      /\/alpha\/explore$/,
      () => expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible(),
    ],
    [() => page.goBack(), /\/alpha$/, () => expect(page.getByTestId("alpha-title")).toBeVisible()],
    [
      () => page.goForward(),
      /\/alpha\/explore$/,
      () => expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible(),
    ],
    [
      () => page.goForward(),
      /\/alpha\/explore\/comet$/,
      () => expect(page.getByRole("heading", { name: "Alpha item comet" })).toBeVisible(),
    ],
    [
      () => page.goForward(),
      /\/beta\/settings$/,
      () => expect(page.getByTestId("beta-title")).toHaveText("Beta settings"),
    ],
    [
      () => page.goBack(),
      /\/alpha\/explore\/comet$/,
      () => expect(page.getByRole("heading", { name: "Alpha item comet" })).toBeVisible(),
    ],
  ];
  for (const [move, url, check] of steps) {
    await move();
    await expect(page).toHaveURL(url);
    await check();
    await expect(productRoot(page)).toHaveCount(1);
  }
  await expectNotReloaded(page);
  await expectCleanUnmounts(page);
  // Neither product's router ever saw a URL outside its base path.
  expect(log.filter(sawForeignUrl)).toEqual([]);
});

test("a product's route matches its name exactly: /ALPHA/editor is not alpha's", async ({
  page,
}) => {
  // In another letter case the shell could not tell which product the URL belongs to, so it
  // skipped the leave flow; the URL is not rewritten either (B2 decision): it is not found.
  await page.goto("/ALPHA/editor");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect(page).toHaveURL(/\/ALPHA\/editor$/);
  await expect(productRoot(page)).toHaveCount(0);
  expect(await shellEvents(page)).toEqual([]);
});

test("a product's route matches its name as written: percent-encoded letters are not its", async ({
  page,
}) => {
  // react-router decodes each segment before it matches routes, so /%61lpha/editor matched
  // alpha's route while the shell and alpha's router, which read the raw path, saw no alpha: the
  // product's router got a URL outside its base path and leaving it skipped the leave flow. Like
  // another letter case, it is not found and not rewritten (B2 decision), and nothing of the
  // product loads.
  const log = consoleLog(page);
  const visit = async (path: string, check: () => Promise<void>) => {
    const requested = new Set<string>();
    const listener = (request: Request) => requested.add(new URL(request.url()).pathname);
    page.on("request", listener);
    await page.goto(path);
    await check();
    page.off("request", listener);
    return requested;
  };
  const notFound = (path: string) => async () => {
    await expect(page.getByTestId("not-found")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(productRoot(page)).toHaveCount(0);
    expect(await shellEvents(page)).toEqual([]);
  };

  const shellOnly = await visit("/nowhere", notFound("/nowhere"));
  const encoded = new Set<string>();
  for (const path of ["/%61lpha/editor", "/al%70ha", "/%61%6C%70%68%61/", "/%62eta/settings"]) {
    for (const url of await visit(path, notFound(path))) encoded.add(url);
  }
  expect(log.filter(sawForeignUrl)).toEqual([]);

  // The exact names still mount the products; what they load beyond the shell is theirs.
  const productFiles = new Set<string>();
  for (const name of ["alpha", "beta"]) {
    const requested = await visit(`/${name}`, async () => {
      await expect(productRoot(page, name)).toHaveCount(1);
    });
    for (const url of requested) if (!shellOnly.has(url)) productFiles.add(url);
  }
  expect(productFiles.size).toBeGreaterThan(0);
  expect([...encoded].filter((url) => productFiles.has(url))).toEqual([]);
});

test("a product moves to another product through chrome@1 navigate", async ({ page }) => {
  const log = consoleLog(page);
  await page.goto("/alpha");
  await page.getByTestId("alpha-open-beta").click();
  await expect(page).toHaveURL(/\/beta\/settings$/);
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  await expect(page).toHaveTitle("Beta · Beta settings");
  await page.getByTestId("beta-open-alpha").click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(productRoot(page)).toHaveCount(1);
  await page.goBack();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  await expectCleanUnmounts(page);
  expect(log.filter(sawForeignUrl)).toEqual([]);
});

test("a back or forward the shell cannot place warns in development and is recorded", async ({
  page,
}, testInfo) => {
  // An entry without history.state.idx (here a plain pushState) leaves the shell nothing to
  // measure: the traversal passes unchecked. The dev server warns; this build, like the
  // preview, has diagnostics on and records it; a production build says nothing (empty.spec).
  const log = consoleLog(page);
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await page.evaluate(() => history.pushState(null, "", "/alpha/plain"));
  await page.goBack();
  await expect(page).toHaveURL(/\/alpha$/);
  const traversals = (await shellEvents(page)).filter(
    (event) => event.type === "traversal-without-index",
  );
  expect(traversals).toEqual([
    expect.objectContaining({ from: "/alpha/plain", to: "/alpha" }) as unknown,
  ]);
  const warnings = log.filter((line) => line.includes("passed unchecked"));
  expect(warnings).toHaveLength(testInfo.project.name === "dev" ? 1 : 0);
});
