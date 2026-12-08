import { expect } from "@playwright/test";
import { chromePath } from "../env.ts";
import { button, label, test, visit } from "./billing-fixture.ts";

test.use({
  locale: "zh-CN",
  launchOptions: {
    ...(chromePath && { executablePath: chromePath }),
    ignoreDefaultArgs: ["--disable-popup-blocking"],
  },
});

for (const slow of [false, true]) {
  test(`desktop opens one public pricing window with popup blocking, slow campaign = ${slow}`, async ({
    page,
    context,
    upstream,
  }) => {
    const requested = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await context.route("https://pricing.example.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Desktop pricing</title>" }),
    );
    await page.addInitScript(() => {
      Object.assign(window, {
        __OPENMOTION_HOST__: {
          async info() {
            return { hostKind: "desktop", contractVersion: "1.0.0", platform: "darwin" };
          },
          async capabilities() {
            return [
              { name: "window", version: "1.0.0", status: "available", methods: [], events: [] },
            ];
          },
          async invoke() {},
          subscribe() {},
        },
      });
    });
    await page.route("**/__od/campaigns", async (route) => {
      requested.resolve();
      await release.promise;
      await route.fallback();
    });
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/__od/campaigns");
    await visit(page);
    await requested.promise;
    if (!slow) {
      release.resolve();
      await response;
      await button(page, "Read summary").click();
      await expect(label(page, "Billing summary")).toContainText('"plan":"plus"');
    }
    await button(page, "Open campaign checkout").click();
    if (slow) {
      const active = await page.evaluate(
        () =>
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(navigator.userActivation.isActive), 6200),
          ),
      );
      release.resolve();
      expect(active).toBe(false);
      await response;
    }
    await expect(label(page, "Checkout result")).toContainText('"opened":true');
    await expect.poll(() => context.pages().length).toBe(2);
    const popup = context.pages()[1]!;
    await expect(popup).toHaveTitle("Desktop pricing");
    expect(new URL(popup.url()).pathname).toBe("/zh/pricing/");
    expect(new URL(popup.url()).searchParams.get("utm_campaign")).toBe("black_friday_2026");
    expect(await popup.evaluate(() => window.opener === null)).toBe(true);
    expect(upstream.handoffs).toHaveLength(0);
  });
}
