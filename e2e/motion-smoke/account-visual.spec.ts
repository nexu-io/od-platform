import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { motionPaths } from "./motion-api.ts";

test.skip(motionSmoke.compatibility || Boolean(motionSmoke.baseURL), "Uses the composed fixture");

const workspace = { id: "visual", name: "Visual workspace", role: "owner" };
const profile = { id: "visual-user", displayName: "North Star" };
const photoUrl = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
const states = ["guest", "initial", "profile-photo"] as const;
const palettes = {
  dark: { hover: "rgb(40, 40, 43)", menu: "rgb(41, 43, 44)" },
  light: { hover: "rgb(237, 237, 237)", menu: "rgb(255, 255, 255)" },
} as const;

for (const width of [390, 1440]) {
  for (const theme of ["dark", "light"] as const) {
    test(`matches the Motion account control at ${width}px in ${theme}`, async ({
      baseURL,
      context,
      page,
    }, info) => {
      if (!baseURL) throw new Error("Missing composed Motion origin");
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await context.setStorageState({
        cookies: [],
        origins: [
          {
            origin: new URL(baseURL).origin,
            localStorage: [{ name: "od.shell.v1.theme", value: JSON.stringify({ theme }) }],
          },
        ],
      });
      let state: (typeof states)[number] = "guest";
      await page.route(
        (url) => url.pathname === motionPaths.account,
        (route) =>
          route.fulfill({
            status: state === "guest" ? 401 : 200,
            json:
              state === "guest"
                ? { errorCode: "auth_required" }
                : {
                    authenticated: true,
                    authMode: "oidc",
                    authMethod: "session_cookie",
                    user: state === "initial" ? profile : { ...profile, avatarUrl: photoUrl },
                    activeWorkspace: workspace,
                    workspaces: [workspace],
                    billing: {
                      plan: "free",
                      balanceUsd: "24.50",
                      quota: { kind: "5h", remainingPercent: 40, resetsAt: null },
                    },
                  },
          }),
      );

      const header = page.locator(".om-app-header");
      const button = header.getByRole("button", { name: "Account menu", exact: true });
      const avatar = button.locator(".om-avatar");
      const outline = avatar.locator(".om-default-avatar-icon-outline");
      const solid = avatar.locator(".om-default-avatar-icon-solid");
      const panel = page.getByRole("group", { name: "Account menu" });

      for (state of states) {
        await page.mouse.move(0, 500);
        await page.goto("/motion/explore", { waitUntil: "domcontentloaded" });
        await expect(avatar).toHaveCSS("width", "30px");
        await expect(avatar).toHaveCSS("height", "30px");
        await expect(header.getByRole("link", { name: "Pricing", exact: true })).toHaveCSS(
          "border-radius",
          "9px",
        );
        if (state === "guest") {
          await expect(outline).toBeVisible();
          await expect(outline.locator("path")).toHaveAttribute("d", /^M20 22H18V20/u);
          await expect(avatar).toHaveCSS("border-width", "1px");
          await expect(avatar).toHaveCSS("border-radius", "9px");
          await button.hover();
          await expect(solid).toBeVisible();
          await expect(outline).toBeHidden();
          await expect(avatar).toHaveCSS("background-color", palettes[theme].hover);
        } else {
          const face = avatar.locator(".od-motion-avatar-face");
          await expect(face).toHaveText("N");
          await expect(face).toHaveCSS("width", "22px");
          await expect(avatar).toHaveCSS("border-radius", "50%");
          await expect(avatar.locator("img")).toHaveCount(0);
          await expect(avatar.locator("[stroke-dasharray]")).toHaveAttribute(
            "stroke-dasharray",
            "40 100",
          );
        }

        await info.attach(`${state}-topbar`, {
          body: await header.screenshot({ animations: "disabled" }),
          contentType: "image/png",
        });
        await button.click();
        await expect(panel).toBeVisible();
        await expect(panel).toBeInViewport({ ratio: 1 });
        await expect(panel).toHaveCSS("width", "258px");
        await expect(panel).toHaveCSS("height", state === "guest" ? "334px" : "418px");
        await expect(panel).toHaveCSS("border-radius", "10px");
        await expect(panel).toHaveCSS("background-color", palettes[theme].menu);
        const settings = panel.getByRole("link", { name: "Settings", exact: true });
        await expect(settings).toBeVisible();
        await expect(settings).toHaveCSS("display", "flex");
        await expect(settings).toHaveCSS("justify-content", "space-between");
        await expect(settings).toHaveCSS("padding-inline-start", "10px");
        await expect(panel.getByRole("button", { name: /Language.*English/u })).toBeVisible();
        await expect(panel.getByRole("link", { name: /What's new/u })).toBeVisible();
        if (state === "guest") {
          await expect(
            panel.getByRole("button", { name: "Sign in with OpenDesign" }),
          ).toBeVisible();
        } else {
          await expect(panel.getByRole("link", { name: /North Star.*Free plan/u })).toBeVisible();
          const balance = panel.getByRole("link", { name: /Remaining 40%/u });
          await expect(balance).toContainText("$24.50");
          await expect(balance).toHaveCSS("display", "grid");
          const meter = balance.locator(".od-motion-quota-meter");
          await expect(meter).toHaveCSS("width", "228px");
          await expect(meter.locator("rect")).toHaveAttribute("width", "40%");
          expect(await meter.getAttribute("style")).toBeNull();
        }
        await info.attach(`${state}-account-menu`, {
          body: await panel.screenshot(),
          contentType: "image/png",
        });
        await page.keyboard.press("Escape");
        await expect(panel).toBeHidden();
      }
    });
  }
}

for (const viewport of [
  { width: 390, height: 667 },
  { width: 844, height: 390 },
]) {
  test(`keeps account preferences usable at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/motion/explore");
    const trigger = page.getByRole("button", { name: "Account menu", exact: true });
    const panel = page.getByRole("group", { name: "Account menu" });
    await trigger.click();
    await expect(panel.locator(".od-motion-account-submenu:visible")).toHaveCount(0);

    const settings = panel.getByRole("link", { name: "Settings", exact: true });
    const identity = panel.locator('a[href="/settings/account"]');
    const subscription = panel.getByRole("link", { name: "Subscription & usage" });
    await settings.press("Home");
    await expect(identity).toBeFocused();
    await identity.press("ArrowDown");
    await expect(subscription).toBeFocused();

    await panel.getByRole("button", { name: /^Appearance/u }).click();
    await expect(page.getByRole("dialog", { name: "Appearance" })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(panel.locator(".od-motion-account-submenu:visible")).toHaveCount(0);

    await panel.getByRole("button", { name: /^Language/u }).click();
    const language = page.getByRole("dialog", { name: "Language" });
    await expect(language).toBeInViewport({ ratio: 1 });
    const turkish = language.getByRole("button", { name: "Türkçe" });
    await turkish.scrollIntoViewIfNeeded();
    await expect(turkish).toBeInViewport({ ratio: 1 });
    await turkish.click();
    await expect(page.locator("html")).toHaveAttribute("lang", "tr");
    await expect(panel).toBeHidden();
  });
}
