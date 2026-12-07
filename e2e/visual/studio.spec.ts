import { expect, type Page } from "@playwright/test";
import { editorScenarios } from "./editor-cases.ts";
import { registerVisualScenarios, type VisualScenario } from "./suite.ts";

const game = "/studios/game";
const fable = "/models/hub/fable-5-2";
const fableReady = '[aria-label^="Curated Fable"], [data-game-id]';
const superAgent = "/super-agent";
const gameMarket = '[aria-label="Game market"]';
const officialGame = '[data-game-id="screw-puzzle"] button';
const player = 'iframe[src*="/games/screw-puzzle/"]';
const brandNavigation = 'nav[aria-label="Brand Kit"]';
const brandKitReady = `${brandNavigation}, .om-explore-features`;
const settingsPanel = ".om-settings-center, .od-settings";
const mcp = ".om-mcp-page";
const claudeMcp = "/mcp-setup/claude";

async function expectClaudeMcp(page: Page) {
  await expect(page.getByRole("tab", { name: "Claude Code", selected: true })).toBeVisible();
}
const settingsSections = [
  "",
  "account",
  "subscription",
  "models",
  "appearance",
  "privacy",
  "mcp",
  "providers",
  "local",
  "general",
  "help",
  "about",
] as const;
const techniqueStudios = ["shorts", "explainer", "3d"] as const;

function studio(id: string, path: string, ready: string): VisualScenario {
  return { id: `v3-${id}`, path, lanePath: `/motion${path}`, ready };
}

function studioHeroReady(page: Page) {
  return page
    .locator(".om-discovery-hero > img")
    .filter({ visible: true })
    .evaluateAll((posters) =>
      posters.some(
        (poster) =>
          poster instanceof HTMLImageElement && poster.complete && poster.naturalWidth > 0,
      ),
    );
}

function studioWithHero(id: string, path: string, ready: string): VisualScenario {
  return {
    ...studio(id, path, ready),
    verifyReady: studioHeroReady,
    interact: async (page) => {
      await expect.poll(() => studioHeroReady(page), { timeout: 18_000 }).toBe(true);
    },
  };
}

async function waitForGame(page: Page) {
  const frame = page.locator(player).first();
  await expect(frame).toBeVisible();
  await expect(frame.contentFrame().locator("canvas, svg, main, button").first()).toBeAttached();
}

const scenarios: VisualScenario[] = [
  studio("game-studio", game, gameMarket),
  {
    ...studio("game-official-catalog", game, officialGame),
    interact: async (page) => {
      const card = page.locator(officialGame).first();
      await expect(card).toBeVisible();
      await card.scrollIntoViewIfNeeded();
    },
  },
  {
    ...studio("game-official-preview", game, officialGame),
    interact: async (page) => {
      await page.locator(officialGame).first().click();
      await waitForGame(page);
    },
  },
  studio("fable", fable, fableReady),
  {
    ...studio("fable-preview", fable, fableReady),
    timeout: 115_000,
    interact: async (page) => {
      await page.getByRole("button", { name: "Play featured game", exact: true }).click();
      const intro = page
        .frameLocator(".om-game-stage iframe")
        .first()
        .getByLabel("your name", { exact: true });
      await expect(intro).toBeVisible({ timeout: 30_000 });
      await intro.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    },
  },
  studio("super-agent", superAgent, '[data-testid="superagent-client-chip-workbuddy"]'),
  {
    ...studio(
      "super-agent-cloud-mcp-dialog",
      superAgent,
      '[data-testid="superagent-client-chip-workbuddy"]',
    ),
    interact: async (page) => {
      await page.getByRole("button", { name: "Configure Cloud MCP", exact: true }).click();
      await expect(page.getByRole("dialog", { name: /MCP/i })).toBeVisible();
    },
  },
  studioWithHero("cinema", "/cinema", ".om-cinema-home"),
  studio("cinema-generation", "/cinema/text-to-video", "textarea"),
  {
    ...studio("motion", "/motion", '[aria-label="Motion templates"]'),
    lanePath: "/motion",
  },
  studio("sound", "/sound", ".om-audio-landing h1"),
  studio("design-generation", "/design/text-to-image", "textarea"),
  studioWithHero("studio-marketing", "/studios/marketing", "main h1, main h2"),
  ...techniqueStudios.map((id) => studio(`studio-${id}`, `/studios/${id}`, "main h1, main h2")),
  {
    ...studio("assets", "/assets", ".om-assets-page"),
    legacyPath: "/assets",
  },
  {
    ...studio("brand-kit", "/brand-kit", brandKitReady),
    legacyPath: "/brand-kit",
  },
  {
    ...studio("brand-kit-official", "/brand-kit", brandKitReady),
    legacyPath: "/brand-kit",
    interact: async (page) => {
      if (new URL(page.url()).pathname.endsWith("/explore")) {
        throw new Error("Official Brand Kit collection is unavailable");
      }
      const tabs = page.locator(brandNavigation);
      await tabs.getByRole("button", { name: "Official collection", exact: true }).click();
      await expect(page.getByRole("button", { name: /^Preview Brand Kit / }).first()).toBeVisible();
    },
  },
  ...settingsSections.map((section) => {
    const path = section ? `/settings/${section}` : "/settings";
    return {
      id: `v3-settings-${section || "index"}`,
      path,
      legacyPath: path,
      ready: section === "mcp" ? `${settingsPanel}, ${mcp}` : settingsPanel,
      interact: async (page: Page) => {
        if (section === "help" || section === "about") {
          await expect(page).toHaveURL((url) => url.pathname === path);
        }
        const loading = page.locator(settingsPanel).getByText("Loading…", { exact: true });
        await expect(loading).toHaveCount(0);
      },
    };
  }),
  studio("mcp", "/mcp-setup", mcp),
  { ...studio("mcp-claude-code", claudeMcp, mcp), interact: expectClaudeMcp },
  {
    ...studio("mcp-manual", `${claudeMcp}?setup=manual`, mcp),
    interact: async (page) => {
      await expectClaudeMcp(page);
      await expect(page.getByRole("button", { name: "Manual setup", exact: true })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    },
  },
];

registerVisualScenarios(
  [...editorScenarios(), ...scenarios].map((scenario) => ({ ...scenario, requireReady: true })),
);
