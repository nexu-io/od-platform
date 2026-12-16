import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { motionMount } from "../../registry/shell-mount.ts";

const destination = "/motion?clip=1#scene";
const auth = motionMount.servicePrefix + "/auth";
const authorize = "https://identity.invalid/authorize";

function navigate(route: Route, url: string) {
  return route.fulfill({
    contentType: "text/html",
    body: `<meta http-equiv="refresh" content="0;url=${url}">`,
  });
}

async function mount(
  page: Page,
  origin: string,
  slow: "authorize" | "callback" | "miss" | "timeout",
) {
  let matched = false;
  let attempts = 0;
  await page.route("**/__od/registry", (route) =>
    route.fulfill({
      json: {
        ...motionMount,
        serviceBase: motionMount.servicePrefix,
        exitOrigin: origin,
        products: [{ name: "motion" }],
      },
    }),
  );
  await page.route("**/motion/_shell/session", (route) =>
    route.fulfill({ json: { state: matched ? "matched" : "motion_signed_out" } }),
  );
  await page.route("**/motion/_svc/motion-api/account/summary*", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user: { id: "motion", appUserId: "platform", displayName: "Alice" },
        activeWorkspace: { id: "personal", name: "Personal", role: "owner" },
      },
    }),
  );
  await page.route(`**${auth}/login?*`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("prompt") === "none") {
      attempts++;
      return navigate(route, authorize);
    }
    expect(route.request().frame()).toBe(page.mainFrame());
    expect(params.get("returnTo")).toBe(destination);
    matched = true;
    return navigate(route, destination);
  });
  await page.route(authorize, async (route) => {
    if (slow === "timeout") return route.fulfill({ contentType: "text/html", body: "Waiting" });
    if (slow === "authorize") await delay(5500);
    return navigate(route, origin + auth + "/callback");
  });
  await page.route(`**${auth}/callback`, async (route) => {
    if (slow === "callback") await delay(6000);
    return navigate(route, auth + "/silent-complete" + (slow === "miss" ? "?od_sso=miss" : ""));
  });
  await page.route(`**${auth}/silent-complete*`, (route) => {
    matched = slow !== "miss";
    return route.fulfill({ contentType: "text/html", body: "Done" });
  });
  await page.goto(destination, { waitUntil: "domcontentloaded" });
  return () => attempts;
}

for (const step of ["authorize", "callback"] as const) {
  test(`keeps mounted Motion login alive during a slow ${step}`, async ({ page, baseURL }) => {
    const summary = page.waitForRequest("**/motion/_svc/motion-api/account/summary*", {
      timeout: 12_000,
    });
    const attempts = await mount(page, baseURL!, step);
    await summary;
    expect(attempts()).toBe(1);
    await expect(page).toHaveURL(destination);
  });
}

for (const failure of ["timeout", "miss"] as const) {
  test(`offers full-page Motion login after ${failure} and returns to the deep link`, async ({
    page,
    baseURL,
  }) => {
    await page.clock.install();
    const attempts = await mount(page, baseURL!, failure);
    if (failure === "timeout") {
      for (const count of [1, 2]) {
        await expect.poll(attempts).toBe(count);
        await page.clock.fastForward(15_000);
      }
    }
    const button = page.getByRole("button", { name: "Continue signing in to Motion" });
    await expect(button).toBeVisible();
    const summary = page.waitForRequest("**/motion/_svc/motion-api/account/summary*");
    await button.click();
    await summary;
    await expect(page).toHaveURL(destination);
    expect(attempts()).toBe(failure === "timeout" ? 2 : 1);
  });
}
