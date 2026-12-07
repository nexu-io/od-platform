import type { Page } from "@playwright/test";
import { registerVisualScenarios, type VisualScenario } from "./suite.ts";

const chrome = ".om-creative-navigation button";
const explore = ".om-explore-features";
const templateSearch = "[aria-label='Search templates']";

async function chooseNavigation(page: Page, name: string) {
  const creative = page.getByRole("navigation", { name: "Creative studio" });
  let item = creative.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
  if (!(await item.isVisible())) {
    await creative
      .getByRole("button", { name: "More Studio", exact: true })
      .click({ timeout: 5_000 });
    item = page
      .locator(".om-creative-navigation, .om-creative-more")
      .getByRole("button", { name, exact: true })
      .filter({ visible: true })
      .first();
    if (!(await item.isVisible())) {
      item = page.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
    }
  }
  await item.click({ timeout: 6_000 });
  if (name === "More Studio") {
    await page.locator(".om-nav-more-panel").waitFor({ timeout: 8_000 });
  }
}

const exploreEntries = [
  ["image", "Image"],
  ["video", "Video"],
  ["audio", "Audio"],
  ["mcp", "MCP"],
  ["super-agent", "Super Agent"],
  ["game", "Game Studio"],
  ["motion", "Motion Studio"],
  ["cinema", "Cinema Studio"],
  ["more-studio", "More Studio"],
] as const;

const scenarios: VisualScenario[] = [
  { id: "home", path: "/", ready: explore },
  { id: "explore", path: "/explore", ready: explore },
  ...exploreEntries.map(([id, name]) => ({
    id: "explore-" + id,
    path: "/explore",
    ready: chrome,
    interact: (page: Page) => chooseNavigation(page, name),
  })),
  { id: "templates", path: "/templates", ready: templateSearch },
  {
    id: "template-detail",
    path: "/templates",
    ready: templateSearch,
    interact: async (page) => {
      await page
        .locator(templateSearch)
        .filter({ visible: true })
        .first()
        .fill("decision", { timeout: 5_000 });
      await page
        .locator("[data-template-id='decision-tree']")
        .filter({ visible: true })
        .first()
        .getByRole("button", { name: /^Preview template / })
        .click({ timeout: 9_000 });
      await page
        .getByRole("button", { name: /^Open and edit/ })
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: 7_000 });
    },
  },
  {
    id: "pricing",
    path: "https://open-design.ai/pricing/",
    lanePath: "https://open-design.powerformer.net/pricing",
    signedInPath: "https://open-design.powerformer.net/pricing",
    ready: "[data-pricing-root][data-personal-pricing-context-resolved='true']",
    signedInReady: "[data-pricing-root][data-personal-pricing-context-state='authenticated']",
    authOrigin: "https://vela-api.powerformer.net",
  },
  { id: "404", path: "/404", ready: "h1, [role=heading][aria-level='1']", expectedStatus: 404 },
  {
    id: "login-redirect",
    path: "/settings/account",
    ready: "h1, [role=heading][aria-level='1']",
    interact: async (page, target) => {
      if (target.endsWith("signed-in")) return;
      const name = /^Sign in(?: now| with OpenDesign)?$/i;
      const signIn = page
        .getByRole("button", { name })
        .or(page.getByRole("link", { name }))
        .filter({ visible: true })
        .first();
      await signIn.waitFor({ timeout: 12_000 });
      const navigated = page.waitForURL((url) => /\/cloud\/login\/?$/.test(url.pathname), {
        waitUntil: "commit",
        timeout: 12_000,
      });
      await Promise.all([navigated, signIn.click({ timeout: 7_000 })]);
      await page
        .getByRole("heading", { name: "Welcome to OpenDesign" })
        .waitFor({ timeout: 8_000 });
    },
  },
];

registerVisualScenarios(scenarios);
