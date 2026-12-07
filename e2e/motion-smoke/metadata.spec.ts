import { expect, test } from "@playwright/test";

test.use({ javaScriptEnabled: false });

test("serves the Motion share card and icons in crawler HTML", async ({ page, request }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  const home = (await response?.text()) ?? "";
  for (const path of [
    "/motion/explore",
    "/motion/templates?template=motion-e6ac921a-f56f-4170-a2be-938cec5d028b",
    "/motion/studios/game",
    "/model-hub/fable-5-2",
  ]) {
    const deepLink = await request.get(path, { headers: { Accept: "*/*" } });
    expect(deepLink.status()).toBe(200);
    expect(await deepLink.text()).toBe(home);
  }
  await expect(page).toHaveTitle("OpenDesign Motion — AI Video & Motion Design");
  const meta = {
    description: /全栈 Agent 视频编辑器/,
    "application-name": "OpenDesign Motion",
    robots: "noindex, nofollow",
    viewport: /viewport-fit=cover/,
    "color-scheme": "light dark",
    "twitter:card": "summary_large_image",
  };
  for (const [name, value] of Object.entries(meta)) {
    await expect(page.locator(`meta[name="${name}"]`)).toHaveAttribute("content", value);
  }
  const image = page.locator('meta[property="og:image"]');
  await expect(image).toHaveAttribute("content", /^https:\/\/releases\.open-design\.ai\/.*\.jpg$/);
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute(
    "content",
    (await image.getAttribute("content"))!,
  );
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "zh_CN");
  const chrome = page.locator('meta[name="theme-color"]');
  await expect(chrome).toHaveAttribute("data-light", "#f4f4f4");
  await expect(chrome).toHaveAttribute("data-dark", "#0c0d0e");
  await expect(page.locator('link[rel="icon"][sizes="32x32"]')).toHaveAttribute(
    "href",
    "/design-system/brand/favicon-32.png",
  );
  await expect(page.locator('link[rel="icon"][sizes="any"]')).toHaveAttribute(
    "href",
    "/design-system/brand/favicon.svg?v=2",
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/design-system/brand/apple-touch-icon.png",
  );
});
