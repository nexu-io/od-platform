import { productApiPrefix } from "@opendesignai/contracts";
import { expect, test } from "@playwright/test";

test("mounts the Game Test fixture at the canonical route and keeps Motion bookmarks", async ({
  page,
  request,
  baseURL,
}) => {
  const registry = await request.get("/__od/registry");
  expect(await registry.json()).toMatchObject({
    products: [{ name: "motion" }, { name: "game", features: { platformGameFixture: true } }],
    home: "/game/app",
  });
  expect(await (await request.get(`${productApiPrefix("game")}/healthz`)).json()).toEqual({
    ok: true,
    fixture: true,
  });
  const fixture = page.getByTestId("game-test-fixture");
  for (const [from, to] of [
    ["/", "/game/app"],
    ["/?utm_source=fixture#landing", "/game/app?utm_source=fixture#landing"],
    ["/game/app/editor/fixture-id", "/game/app/editor/fixture-id"],
  ] as const) {
    expect((await page.goto(from))?.status()).toBe(200);
    await expect(page).toHaveURL(new URL(to, baseURL).href);
    await expect(fixture).toBeVisible();
    await expect(fixture).toContainText("Mount: /game/app");
    await expect(fixture).toContainText("Product: game");
    await expect(fixture).toContainText("Shell session: unavailable");
    await expect(fixture).toContainText("Tracking capability: available");
  }
  await fixture.getByRole("button", { name: "Continue with Motion" }).click();
  await expect(page).toHaveURL(new URL("/motion/explore", baseURL).href);
  await expect(fixture).toHaveCount(0);
  for (const [from, to] of [
    ["/game/old-id?source=bookmark#play", "/motion/studios/game/old-id?source=bookmark#play"],
    ["/motion/studios/game/old-id", "/motion/studios/game/old-id"],
    ["/?project=old-id#project/old-id", "/motion/?project=old-id#project/old-id"],
  ] as const) {
    await page.goto(from);
    await expect(page).toHaveURL(new URL(to, baseURL).href);
    await expect(fixture).toHaveCount(0);
    await expect(page.getByTestId("product-notice")).toHaveAttribute(
      "data-od-notice",
      "unavailable",
    );
  }
});
