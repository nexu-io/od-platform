import { expect, type Page } from "@playwright/test";
import { registerVisualScenarios, type VisualScenario } from "./suite.ts";

const chrome = ".om-creative-navigation button";
const explore = ".om-explore-features";
const moreStudioPanel = ".om-nav-more-panel";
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
}

const exploreEntries = [
  ["image", "Image", "/create/text-to-image", "h1:text-is('Create image')"],
  ["video", "Video", "/create/text-to-video", "h1:text-is('Create video')"],
  ["audio", "Audio", "/audio/music", "h1:text-is('Audio')"],
  ["mcp", "MCP", "/mcp-setup", ".om-mcp-page"],
  ["super-agent", "Super Agent", "/agent", '[data-testid="superagent-client-chip-workbuddy"]'],
  ["game", "Game Studio", "/studios/game", '[aria-label="Game market"]'],
  ["motion", "Motion Studio", "/motion", '[aria-label="Motion templates"]'],
  ["cinema", "Cinema Studio", "/cinema", ".om-cinema-home"],
] as const;

const scenarios: VisualScenario[] = [
  { id: "home", path: "/", ready: explore },
  { id: "explore", path: "/explore", ready: explore },
  ...exploreEntries.map(([id, name, path, content]): VisualScenario => {
    const verifyReady = (page: Page) =>
      page
        .locator("body")
        .filter({ hasNot: page.locator(explore).filter({ visible: true }) })
        .locator(content)
        .filter({ visible: true })
        .evaluateAll(
          (matches, expected) =>
            matches.some((element) => element.isConnected) &&
            (location.pathname === expected || location.pathname === `/motion${expected}`),
          path,
        );
    return {
      id: "explore-" + id,
      path: "/explore",
      ready: chrome,
      requireReady: true,
      verifyReady,
      interact: async (page) => {
        await chooseNavigation(page, name);
        await expect.poll(() => verifyReady(page), { timeout: 28_000 }).toBe(true);
      },
    };
  }),
  {
    id: "explore-more-studio",
    path: "/explore",
    ready: chrome,
    requireReady: true,
    verifyReady: (page) => page.locator(moreStudioPanel).isVisible(),
    interact: async (page) => {
      await chooseNavigation(page, "More Studio");
      await page.locator(moreStudioPanel).waitFor({ timeout: 8_000 });
    },
  },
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
