import { join } from "node:path";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "@playwright/test";
import { appearanceEvidence, observeFirstPaint } from "./appearance.ts";
import { configureReadOnly } from "./read-only.ts";
import { pageStructure } from "./structure.ts";

type VisualTarget =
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
  signedInReady?: string;
  authOrigin?: string;
  expectedStatus?: number;
  ready?: string;
  requireReady?: boolean;
  timeout?: number;
  masks?: readonly string[];
  interact?: (page: Page, target: VisualTarget) => Promise<void>;
  verifyReady?: (page: Page) => Promise<boolean>;
}

interface Target {
  name: VisualTarget;
  origin: string;
  path: string;
  state?: Exclude<BrowserContextOptions["storageState"], string | undefined>;
}

const masks = [
  "time, [role='timer']",
  ".od-frame select[aria-label=Workspace]",
  ".od-account-name",
  ".om-gallery-avatar",
  ".om-gallery-card img",
  ".om-gallery-card video",
  ".om-gallery-card iframe",
  ".om-gallery-card-bottom",
  "[data-amr-avatar-fallback]",
  "[data-amr-name]",
  "[data-amr-email]",
  "[data-amr-menu] img",
  ".om-account-trigger .om-avatar",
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
  preferences.push({
    name: "openmotion.black-friday-banner.dismissed-on",
    value: new Date().toISOString().slice(0, 10),
  });
  return {
    cookies: state?.cookies ?? [],
    origins: [
      {
        origin,
        localStorage: [
          ...previous.filter(({ name }) => !preferences.some((entry) => entry.name === name)),
          ...preferences,
        ],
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

async function signedInSession(context: BrowserContext, origin: string) {
  const response = await context.request.get(new URL("/auth/me", origin).href, {
    maxRedirects: 0,
    timeout: 10_000,
  });
  if (!response.ok()) return false;
  const data = (await response.json()) as { authenticated?: boolean };
  return data.authenticated === true;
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
  const projectId = /\/editor\/([^/]+)$/.exec(initial.pathname)?.[1];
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
    const redirects = new Set<string>();
    const documents = new Set<string>();
    const forwardedDocuments = new Set<string>();
    await configureReadOnly(
      context,
      target.name === "production-public",
      (from, status, to) => {
        forwardedDocuments.add(from.href);
        documents.add(`${status} ${publicUrl(from.href)}`);
        redirects.add(publicUrl(to.href));
      },
      signedIn && projectId ? { id: projectId, origin: initial.origin } : undefined,
    );
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await observeFirstPaint(page);
    let documentStatus: number | null = null;
    page.on("response", (response) => {
      const request = response.request();
      if (
        !request.isNavigationRequest() ||
        !response.url().startsWith("http") ||
        forwardedDocuments.has(response.url()) ||
        request.frame() !== page.mainFrame()
      )
        return;
      documentStatus = response.status();
      documents.add(`${documentStatus} ${publicUrl(response.url())}`);
      if (request.redirectedFrom()) redirects.add(publicUrl(response.url()));
    });
    const notes: string[] = [];
    try {
      await page.goto(initial.href, { waitUntil: "commit", timeout: 17_000 });
    } catch {
      notes.push("Navigation did not commit");
    }
    const ready = scenario.ready ?? "body";
    let reachedExpectedState = false;
    try {
      await page.locator(ready).filter({ visible: true }).first().waitFor({ timeout: 16_000 });
      try {
        await scenario.interact?.(page, target.name);
        reachedExpectedState = true;
      } catch {
        notes.push("Page interaction did not reach the expected state");
      }
    } catch {
      notes.push("Expected UI did not become ready");
    }
    try {
      await page.waitForLoadState("networkidle", { timeout: 4_000 });
    } catch {
      notes.push("Network did not settle within 4 seconds");
    }
    if (signedIn) {
      try {
        if (scenario.signedInReady) {
          await page.locator(scenario.signedInReady).first().waitFor({ timeout: 10_000 });
        } else if (!(await signedInSession(context, target.origin))) {
          throw new Error("No active test session");
        }
      } catch {
        throw new Error("Signed-in verification failed");
      }
    }
    const expected = scenario.expectedStatus;
    if (
      documentStatus === null ||
      (expected === undefined
        ? documentStatus < 200 || documentStatus >= 300
        : documentStatus !== expected)
    ) {
      reachedExpectedState = false;
      notes.push("Unexpected main document HTTP status");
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
    if (reachedExpectedState && scenario.verifyReady) {
      try {
        reachedExpectedState = await scenario.verifyReady(page);
        if (!reachedExpectedState) notes.push("Expected UI changed before the screenshot");
      } catch {
        reachedExpectedState = false;
        notes.push("Expected UI could not be verified before the screenshot");
      }
    }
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
        documentStatus,
        redirects: [...redirects],
        notes,
        ready: reachedExpectedState,
        structure,
        appearance: await appearanceEvidence(page),
      },
    };
  } finally {
    await context.close();
  }
}
