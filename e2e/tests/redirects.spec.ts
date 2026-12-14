import { expect, test } from "@playwright/test";

test("/ leads to the registry's home", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/alpha\/explore$/);
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
});

test("old URLs move under their product, with the query string and the hash", async ({
  page,
  baseURL,
}) => {
  const cases: [string, string][] = [
    ["/editor/p_1?session=s_1#project/p_1?t=3", "/motion/editor/p_1?session=s_1#project/p_1?t=3"],
    ["/models/openai/gpt-image?tab=pricing", "/motion/models/openai/gpt-image?tab=pricing"],
    ["/game/app", "/studios/game"],
    ["/studios/shorts", "/motion/studios/shorts"],
    ["/?page=skills&embed=1#project/p_2", "/motion/?page=skills&embed=1#project/p_2"],
    [
      "/?page=settings&section=brand-kit&kit=kit_1#details",
      "/motion/?page=settings&section=brand-kit&kit=kit_1#details",
    ],
    ["/settings/brand-kit?kit=kit_1#details", "/motion/brand-kit?kit=kit_1#details"],
    ["/#project/p_3", "/motion/#project/p_3"],
    // A backslash in the query or the hash does not stop the redirect.
    ["/editor/p_4?next=a\\b#project/\\x", "/motion/editor/p_4?next=a\\b#project/\\x"],
  ];
  for (const [from, to] of cases) {
    await page.goto(from);
    await expect(page, from).toHaveURL(new URL(to, baseURL).href);
    // Motion and Game are enabled in the registry but not built into this shell.
    await expect(page.getByTestId("product-notice")).toHaveAttribute(
      "data-od-notice",
      "unavailable",
    );
  }
});

test("a Brand Kit path bookmark opens shell Settings when Motion is disabled", async ({
  page,
  baseURL,
}) => {
  await page.route("**/__od/registry", (route) =>
    route.fulfill({ json: { products: [{ name: "alpha" }] } }),
  );

  await page.goto("/settings/brand-kit?kit=kit_1#details");
  await expect(page).toHaveURL(new URL("/settings", baseURL).href);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
});

for (const checkout of ["success", "cancel"]) {
  test(`returns from checkout ${checkout} to Explore`, async ({ page, baseURL }) => {
    const suffix = `?checkout=${checkout}&from=pricing#return`;
    await page.goto(`/${suffix}`);
    await expect(page).toHaveURL(new URL(`/motion/explore${suffix}`, baseURL).href);
  });
}

test("unknown and hostile URLs stay in the app and show not found", async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? "").origin;
  for (const path of [
    "/nowhere",
    "//evil.example/editor",
    "/editor//evil.example",
    "/models//evil.example",
  ]) {
    // Absolute, so that `//evil.example` is a path on the shell's origin, as a pasted link is.
    await page.goto(`${origin}${path}`);
    await expect(page.getByTestId("not-found"), path).toBeVisible();
    expect(new URL(page.url()).origin, path).toBe(origin);
    expect(page.url(), path).not.toContain("/motion");
  }
});

for (const [section, target, heading] of [
  ["providers", "models", "Models"],
  ["local", "models", "Models"],
  ["general", "appearance", "Appearance"],
] as const) {
  test(`old ${section} settings URLs open ${heading}`, async ({ page, baseURL }) => {
    for (const from of [
      `/settings/${section}?embed=1#settings`,
      `/?page=settings&section=${section}&embed=1#settings`,
    ]) {
      await page.goto(from);
      await expect(page).toHaveURL(new URL(`/settings/${target}?embed=1#settings`, baseURL).href);
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
  });
}

for (const enabled of [true, false]) {
  test(`Game links respect the active owner (Game enabled=${enabled})`, async ({
    page,
    baseURL,
  }) => {
    if (!enabled) {
      await page.route("**/__od/registry", (route) =>
        route.fulfill({ json: { products: [{ name: "motion" }] } }),
      );
    }

    for (const [from, suffix] of [
      ["/game", ""],
      ["/game/arcade/level", "/arcade/level"],
      ["/studios/game", ""],
      ["/studios/game/arcade", "/arcade"],
      ["/motion/studios/game", ""],
      ["/motion/studios/game/arcade/level", "/arcade/level"],
    ]) {
      const query = "?game=arcade&source=old#play";
      const target =
        enabled && (from === "/game" || from === "/studios/game")
          ? "/studios/game"
          : "/motion/studios/game";
      await page.goto(`${from}${query}`);
      await expect(page, from).toHaveURL(new URL(`${target}${suffix}${query}`, baseURL).href);
      await expect(page.getByTestId("product-notice")).toHaveAttribute(
        "data-od-notice",
        "unavailable",
      );
    }
  });
}
