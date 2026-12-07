import { expect, test } from "@playwright/test";

test("follows the gateway Game redirect into Motion", async ({ page, baseURL }) => {
  const search = "?game=arcade&from=bookmark";
  const hash = "#play";
  for (const suffix of ["", "/text-to-video"]) {
    const document = await page.goto(`/game${suffix}${search}${hash}`);
    const upstream = await document?.request().redirectedFrom()?.response();
    expect(upstream?.status()).toBe(301);
    expect(upstream?.headers().location).toBe(`/studios/game${suffix}${search}`);
    expect(document?.status()).toBe(200);
    await expect(page).toHaveURL(
      new URL(`/motion/studios/game${suffix}${search}${hash}`, baseURL).href,
    );
    await expect(page.getByTestId("product-notice")).toHaveAttribute(
      "data-od-notice",
      "unavailable",
    );
  }
});
