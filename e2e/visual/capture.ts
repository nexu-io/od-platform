import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { appearanceEvidence, observeFirstPaint } from "./appearance.ts";
import { pageStructure } from "./structure.ts";

export type VisualTarget =
  | "production-public"
  | "gr-a-public"
  | "gr-a-signed-in"
  | "legacy-test-signed-in";

export interface VisualScenario {
  id: string;
  path: string;
  lanePath?: string;
  signedInPath?: string;
  legacyPath?: string;
  ready?: string;
  masks?: readonly string[];
  interact?: (page: Page, target: VisualTarget) => Promise<void>;
}

interface Target {
  name: VisualTarget;
  origin: string;
  path: string;
  state?: Exclude<BrowserContextOptions["storageState"], string | undefined>;
}

const masks = [
  "time",
  ".od-frame select[aria-label=Workspace]",
  ".om-gallery-avatar",
  ".om-gallery-card img",
  ".om-gallery-card video",
  ".om-gallery-card iframe",
  ".om-gallery-card-bottom",
  "[aria-label='Account menu'] .om-avatar",
  ".od-settings__card:has(>strong) > :is(strong,span,p)",
];
const freeze = `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
`;

const publicUrl = (url: string) => {
  const parsed = new URL(url);
  return url.startsWith("http") ? parsed.origin + parsed.pathname : parsed.protocol;
};

function themeState(origin: string, theme: "dark" | "light", state: Target["state"]) {
  const keys = ["od.shell.v1.theme", "hf-studio-ui-preferences"];
  const previous = state?.origins.find((entry) => entry.origin === origin)?.localStorage ?? [];
  const preferences = keys.map((name) => {
    const saved = previous.find((entry) => entry.name === name)?.value;
    const value = JSON.stringify({ ...readPreference(saved), theme, embeddedTheme: theme });
    return { name, value };
  });
  return {
    cookies: state?.cookies ?? [],
    origins: [
      {
        origin,
        localStorage: [...previous.filter(({ name }) => !keys.includes(name)), ...preferences],
      },
    ],
  };
}

function readPreference(value: string | undefined): Record<string, unknown> {
  try {
    return JSON.parse(value ?? "{}") as Record<string, unknown>;
  } catch {
    // fail-open: stale test state can contain malformed legacy preferences.
    return {};
  }
}

async function concealIdentity(page: Page) {
  await page.evaluate(() => {
    const signout = [...document.querySelectorAll(".od-frame__actions button")].find(
      (button) => button.textContent === "Sign out",
    );
    for (const child of signout?.parentElement?.childNodes ?? []) {
      if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
      const span = document.createElement("span");
      span.setAttribute("data-visual-identity", "");
      child.replaceWith(span);
      span.append(child);
    }
    const elements = document.querySelectorAll("p,span,strong,button,li");
    for (const element of elements) {
      if (!element.children.length && /[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(element.textContent)) {
        element.setAttribute("data-visual-identity", "");
      }
    }
  });
}

export async function capture(
  browser: Browser,
  options: BrowserContextOptions,
  target: Target,
  scenario: VisualScenario,
  directory: string,
) {
  const initial = new URL(target.path, target.origin);
  const signedIn = target.name.endsWith("signed-in");
  if (signedIn && initial.origin !== target.origin)
    throw new Error("Signed-in cases require the test origin");
  const context = await browser.newContext({
    ...options,
    storageState: themeState(
      initial.origin,
      options.colorScheme === "light" ? "light" : "dark",
      target.state,
    ),
  });
  try {
    await context.addCookies([{ name: "od_bf_magi2_modal_seen", value: "1", url: initial.origin }]);
    await context.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        request.method() === "GET" &&
        !/\/(?:auth|oauth)\/(?:logout|callback)(?:\/|$)/.test(url.pathname)
      ) {
        return route.continue();
      }
      return route.abort();
    });
    const page = await context.newPage();
    await observeFirstPaint(page);
    const redirects = new Set<string>();
    const documents = new Set<string>();
    page.on("response", (response) => {
      if (response.request().isNavigationRequest() && response.url().startsWith("http")) {
        documents.add(`${response.status()} ${publicUrl(response.url())}`);
      }
      if (response.request().redirectedFrom()) redirects.add(publicUrl(response.url()));
    });
    const notes: string[] = [];
    try {
      await page.goto(initial.href, { waitUntil: "commit", timeout: 17_000 });
    } catch {
      notes.push("Navigation did not commit");
    }
    const ready = scenario.ready ?? "body";
    try {
      await page.locator(ready).filter({ visible: true }).first().waitFor({ timeout: 12_000 });
      await scenario.interact?.(page, target.name);
    } catch {
      notes.push("Expected UI did not become ready");
    }
    try {
      await page.waitForLoadState("networkidle", { timeout: 4_000 });
    } catch {
      notes.push("Network did not settle within 4 seconds");
    }
    const activeMasks = [...masks, ...(scenario.masks ?? []), "[data-visual-identity]"];
    try {
      await page.waitForFunction(() => document.fonts.status === "loaded", undefined, {
        timeout: 5_000,
      });
    } catch {
      notes.push("Fonts did not settle within 5 seconds");
    }
    await page.evaluate(() =>
      document.querySelectorAll("video,audio").forEach((media) => {
        if (media instanceof HTMLMediaElement) media.pause();
      }),
    );
    if (signedIn) await concealIdentity(page);
    const structure = await pageStructure(page, !signedIn, activeMasks);
    const image = await page.screenshot({
      path: join(directory, target.name + ".png"),
      animations: "disabled",
      caret: "hide",
      timeout: 8_000,
      style: freeze + activeMasks.join(",") + " { visibility: hidden !important; }",
    });
    return {
      image,
      evidence: {
        target: target.name,
        url: publicUrl(page.url()),
        documents: [...documents],
        redirects: [...redirects],
        notes,
        structure,
        appearance: await appearanceEvidence(page),
      },
    };
  } finally {
    await context.close();
  }
}
