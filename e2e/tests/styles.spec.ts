import { findGlobalSelectors } from "@opendesignai/contracts/testing";
import { stylesheetModule } from "../../scripts/lib/stylesheet-module.ts";
import { expect, test, type Page } from "@playwright/test";

/** Top-level cascade layer names, in the order the document establishes them. */
function layerOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const order: string[] = [];
    const add = (name: string) => {
      const top = name.split(".")[0] ?? name;
      if (!order.includes(top)) order.push(top);
    };
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSLayerStatementRule) rule.nameList.forEach(add);
        else if (rule instanceof CSSLayerBlockRule) add(rule.name);
      }
    }
    return order;
  });
}

type Sheet = { host: boolean; source: string; topLevel: string[]; css: string };

function sheets(page: Page): Promise<Sheet[]> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>(
        "style, link[rel=stylesheet]",
      ),
    ].map((element) => {
      const rules = [...(element.sheet?.cssRules ?? [])];
      return {
        host: element.hasAttribute("data-od-host"),
        source:
          element.getAttribute("data-vite-dev-id") ??
          element.getAttribute("href") ??
          "inline <style>",
        topLevel: rules.map((rule) =>
          rule instanceof CSSLayerStatementRule
            ? `@layer ${rule.nameList.join(",")};`
            : rule instanceof CSSLayerBlockRule
              ? `@layer ${rule.name}`
              : rule.constructor.name,
        ),
        css: rules.map((rule) => rule.cssText).join("\n"),
      };
    }),
  );
}

test("the od layer comes first and holds every rule of the shell", async ({ page }) => {
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  // `od` first; alpha's Tailwind layers after it (none of them nested in `od`).
  expect(await layerOrder(page)).toEqual(["od", "theme", "base", "components", "utilities"]);
  const host = (await sheets(page)).filter((sheet) => sheet.host);
  expect(host.length).toBeGreaterThanOrEqual(2);
  for (const sheet of host) {
    for (const rule of sheet.topLevel) {
      expect(rule, sheet.source).toMatch(
        /^@layer od(\.[a-z]+)?(,od\.[a-z]+)*;?$|^CSSPropertyRule$/,
      );
    }
  }
});

test("a mounted product fills the viewport below shell chrome and shell pages keep their padding", async ({
  page,
}) => {
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  const main = page.getByRole("main");
  const product = main.locator('[data-od-product="alpha"]');
  await expect(main).toHaveCSS("padding", "0px");
  expect(
    await product.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const mainBox = element.closest(".od-frame__main")!.getBoundingClientRect();
      return {
        startsAtMain: Math.abs(box.top - mainBox.top) < 1,
        fillsWidth: box.left === 0 && box.right === document.documentElement.clientWidth,
        reachesViewportBottom: Math.abs(box.bottom - window.innerHeight) < 1,
      };
    }),
  ).toEqual({ startsAtMain: true, fillsWidth: true, reachesViewportBottom: true });

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(main).toHaveCSS("padding", "20px");
  await page.goto("/delta");
  await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "mount");
  await expect(main).toHaveCSS("padding", "20px");
});

test("data-od-host marks the shell's stylesheets and nothing else", async ({ page }) => {
  await page.goto("/beta");
  await expect(page.getByTestId("beta-title")).toBeVisible();
  await page
    .getByRole("navigation", { name: "Products" })
    .getByRole("link", { name: "Explore" })
    .click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  const all = await sheets(page);
  const host = all.filter((sheet) => sheet.host).map((sheet) => sheet.source);
  const products = all.filter((sheet) => !sheet.host);
  // The inline @layer statement and the shell's own CSS (a <style> in dev, a <link> when built).
  expect(host).toContain("inline <style>");
  expect(
    host.some((source) =>
      /apps\/shell\/src\/styles\/shell\.css$|^\/assets\/index-[\w-]+\.css$/.test(source),
    ),
  ).toBe(true);
  expect(host.every((source) => !/fixtures\//.test(source))).toBe(true);
  // Beta's and alpha's stylesheets stay attributed to them, and pass the contract's check.
  expect(products.length).toBe(2);
  for (const sheet of products) {
    expect(findGlobalSelectors(sheet.css), sheet.source).toEqual([]);
  }
});

test("computed styles: the shell's base reaches products, product styles win, the frame is untouched", async ({
  page,
}) => {
  // Computed styles of the frame: the header, a navigation link that is never current, <body>.
  const frame = () =>
    page.evaluate(() => {
      const probes = {
        header: [
          ".od-frame__header",
          "display padding-top padding-left border-bottom-width gap font-size",
        ],
        link: ['.od-nav__link[href="/beta"]', "font-size line-height color margin-top"],
        body: ["body", "margin-top margin-left line-height"],
      } as const;
      const out: Record<string, Record<string, string>> = {};
      for (const [name, [selector, keys]] of Object.entries(probes)) {
        const element = document.querySelector(selector);
        const style = element ? getComputedStyle(element) : null;
        out[name] = Object.fromEntries(
          keys.split(" ").map((key) => [key, style?.getPropertyValue(key) ?? ""]),
        );
      }
      return out;
    });
  await page.goto("/nowhere");
  await expect(page.getByTestId("not-found")).toBeVisible();
  const before = await frame();
  expect(before.body).toMatchObject({ "margin-top": "0px", "margin-left": "0px" });

  await page
    .getByRole("navigation", { name: "Products" })
    .getByRole("link", { name: "Alpha home" })
    .click();
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  expect(await frame()).toEqual(before);

  const probe = await page.evaluate(() => {
    const out: Record<string, string> = {};
    for (const [key, testId, property] of [
      ["titleSize", "alpha-title", "font-size"],
      ["titleWeight", "alpha-title", "font-weight"],
      ["plainMargin", "alpha-plain", "margin-top"],
      ["accent", "alpha-accent", "color"],
    ] as const) {
      const element = document.querySelector(`[data-testid="${testId}"]`);
      out[key] = element ? getComputedStyle(element).getPropertyValue(property) : "";
    }
    const token = document.createElement("span");
    token.style.color = "var(--od-color-accent)";
    document.body.append(token);
    out.shellAccent = getComputedStyle(token).color;
    token.remove();
    return out;
  });
  // Alpha's utility, its h1 otherwise reset by the shell's preflight.
  expect(probe.titleSize).toBe("24px");
  expect(probe.titleWeight).toBe("700");
  // No preflight in alpha: the shell's reaches it.
  expect(probe.plainMargin).toBe("0px");
  // Alpha reads the shell's token.
  expect(probe.accent).toBe(probe.shellAccent);

  // Any product rule beats any rule in `od`, whatever its specificity or position.
  await page.addStyleTag({
    content:
      "@layer od.base { html body [data-od-product] h1[data-testid='alpha-title'] { font-size: 99px } }",
  });
  expect(
    await page.getByTestId("alpha-title").evaluate((h1) => getComputedStyle(h1).fontSize),
  ).toBe("24px");
});

test.describe("built product lazy styles", () => {
  test.beforeEach(() => {
    test.skip(
      test.info().project.name !== "preview",
      "Vite emits stylesheet links in production builds",
    );
  });

  test("loads on demand, releases on switch and unmount, and restores cached chunks", async ({
    page,
  }) => {
    await page.goto("/alpha?lazyStyle");
    const button = page.getByTestId("alpha-lazy");
    const css = page.locator('link[rel=stylesheet][href*="lazy-style"]');
    const host = page.locator("link[rel=stylesheet][data-od-host]");
    const shellStyles = () =>
      host.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
    const before = await shellStyles();
    expect(before.length).toBeGreaterThan(0);
    await expect(button).toBeVisible();
    await expect(css).toHaveCount(0);
    await button.click();
    await expect(button).toHaveText("Loaded");
    await expect(button).toHaveCSS("color", "rgb(12, 34, 56)");
    await expect(css).toHaveCount(1);
    await page.getByRole("link", { name: "Beta home" }).click();
    await expect(page.getByTestId("beta-title")).toHaveCSS("font-size", "22px");
    expect(await shellStyles()).toEqual(before);
    await expect(css).toHaveCount(0);
    await page.goBack();
    await expect(css).toHaveCount(1);
    await expect(button).toHaveCSS("color", "rgb(12, 34, 56)");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(css).toHaveCount(0);
    expect(await shellStyles()).toEqual(before);
  });

  test("offers a working reload when lazy CSS fails", async ({ page }) => {
    await page.route("**/*lazy-style*.css", (route) => route.abort(), { times: 2 });
    await page.goto("/alpha?lazyStyle");
    const button = page.getByTestId("alpha-lazy");
    await Promise.all([page.waitForEvent("load"), button.click()]);
    await button.click();
    const notice = page.getByRole("status").filter({ hasText: "This product failed to start." });
    await expect(notice).toHaveAttribute("data-od-notice", "mount");
    await notice.getByRole("button", { name: "Reload this page" }).click();
    await button.click();
    await expect(button).toHaveCSS("color", "rgb(12, 34, 56)");
  });
});

test("the hosted stylesheet module waits for CSS, deduplicates links and rejects errors", async ({
  page,
}) => {
  await page.route("**/hosted/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".js"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stylesheetModule(path.endsWith("bad.js") ? "missing.css" : "view.css"),
      });
    if (path.endsWith("missing.css")) return route.abort();
    if (path.endsWith("view.css"))
      return route.fulfill({ contentType: "text/css", body: "p {color:rgb(4, 5, 6)}" });
    return route.fulfill({ contentType: "text/html", body: "<p>Game</p>" });
  });
  await page.goto("/hosted/index.html");
  const color = await page.evaluate(async () => {
    const path = "/hosted/assets/style.js";
    await import(path);
    await import(path + "?second");
    return getComputedStyle(document.querySelector("p")!).color;
  });
  expect(color).toBe("rgb(4, 5, 6)");
  await expect(page.locator('link[href$="/hosted/assets/view.css"]')).toHaveCount(1);
  const failed = page.evaluate(async (path) => {
    await import(path);
  }, "/hosted/assets/bad.js");
  await expect(failed).rejects.toThrow("Could not load stylesheet");
});
