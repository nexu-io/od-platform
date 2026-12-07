import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startPackedDevRuntime } from "../../scripts/lib/dev-runtime-fixture.ts";

test("the packed dev runtime loads and updates an external product and diagnoses an incompatible manifest", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "dev");
  test.setTimeout(90_000);
  await using fixture = await startPackedDevRuntime();
  await page.goto(fixture.origin);
  await expect(page).toHaveURL(`${fixture.origin}/alpha/explore`);
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(page.locator('link[data-od-host][rel="stylesheet"]')).toHaveCount(1);

  await expect(page.getByRole("button", { name: "Report 401" })).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.fixtureReady = "true";
  });
  const component = join(fixture.dir, "src/SessionProbe.tsx");
  const source = await readFile(component, "utf8");
  await writeFile(component, source.replace("Report 401", "Report auth failure"));
  await expect(page.getByRole("button", { name: "Report auth failure" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");

  const manifest = join(fixture.dir, "open-design.json");
  const product = JSON.parse(await readFile(manifest, "utf8"));
  product.od.capabilities.push("missing-cap@9");
  await writeFile(manifest, JSON.stringify(product));
  const panel = page.getByTestId("od-dev-negotiation-panel");
  await expect(panel).toContainText("missing-cap@9");
  await expect(panel).toContainText("npm install -D");
  await expect(page.locator('[data-od-product="alpha"]')).toHaveCount(0);

  await page.goto(`${fixture.origin}/settings`);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
});
