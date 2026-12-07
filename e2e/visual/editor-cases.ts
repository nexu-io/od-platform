import { expect, type Page } from "@playwright/test";
import { visualRegression } from "../env.ts";
import { motionPaths } from "../motion-smoke/motion-api.ts";
import type { VisualScenario } from "./suite.ts";

const exportTrigger = "header-export";
const gate = "project-auth-required";
const clip = '[data-clip="true"]';
const masks = [
  ".motion-header-project",
  ".motion-timeline-timecode",
  '.motion-autosave-status[data-state="saved"]',
  "video",
];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type EditorState = "empty" | "content";
type EditorAction = (page: Page) => Promise<void>;

function editorPath(id: string | undefined) {
  if (id && !uuid.test(id)) throw new Error("Visual fixture project ID must be a UUID");
  return id ? `/editor/${id}` : "/editor";
}

function editorScenario(id: string, state: EditorState, interact?: EditorAction): VisualScenario {
  const laneId = visualRegression.laneProjects[state];
  const legacyId = visualRegression.legacyProjects[state];
  const lane = editorPath(laneId);
  const legacy = editorPath(legacyId);
  return {
    id: `v3-editor-${id}`,
    path: "/editor",
    lanePath: "/motion/editor",
    signedInPath: `/motion${lane}`,
    legacyPath: legacy,
    ready: `[data-testid="${exportTrigger}"], [data-testid="${gate}"]`,
    signedInReady: `[data-testid="${exportTrigger}"]`,
    masks,
    interact: async (page, target) => {
      if (!target.endsWith("signed-in")) {
        await expect(page.getByTestId(gate)).toBeVisible();
        return;
      }
      const fixture = target === "gr-a-signed-in" ? laneId : legacyId;
      if (!fixture) throw new Error(`Missing ${state} editor fixture for ${target}`);
      await expect(page.getByTestId(exportTrigger)).toBeVisible();
      const clips = page.locator(clip);
      if (state === "empty") {
        const catalog = new URL(motionPaths.projects, page.url());
        const response = await page.request.get(catalog.href, { timeout: 8_000, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        const { projects } = (await response.json()) as {
          projects: { id: string; templateId?: string | null }[];
        };
        const project = projects.find(({ id: projectId }) => projectId === fixture);
        expect(project).toBeDefined();
        expect(project?.templateId ?? null).toBeNull();
      } else {
        await expect(clips.first()).toBeVisible({ timeout: 20_000 });
      }
      await interact?.(page);
    },
  };
}

async function exportDialog(page: Page) {
  await page.getByTestId(exportTrigger).click();
  const dialog = page.getByTestId("export-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

function menu(name: string) {
  return async (page: Page) => {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByRole("menu").first()).toBeVisible();
  };
}

async function openPanel(page: Page, name: string) {
  const panel = page.getByRole("tab", { name, exact: true }).filter({ visible: true }).first();
  const railButton = page.getByRole("button", { name, exact: true }).filter({ visible: true });
  if (await railButton.count()) await railButton.first().click();
  await expect(panel).toBeVisible();
}

async function expectNarrowCollapsedRail(page: Page, name: string) {
  if ((page.viewportSize()?.width ?? Infinity) > 390) return false;
  const rail = page.getByRole("button", { name, exact: true });
  await expect(rail).toBeVisible();
  await expect(rail).toBeDisabled();
  await expect(rail).toHaveAttribute("aria-expanded", "false");
  return true;
}

export function editorScenarios() {
  return [
    editorScenario("empty", "empty"),
    editorScenario("content", "content", async (page) => {
      await expect(page.locator('[data-studio-control="playback"]')).toBeEnabled({
        timeout: 20_000,
      });
      await expect(page.getByRole("button", { name: "Retry preview", exact: true })).toBeHidden();
    }),
    editorScenario("timeline", "content", async (page) => {
      await page.getByRole("treegrid", { name: "Timeline tracks" }).focus();
      await expect(page.locator('[data-studio-control="timeline-zoom"]')).toBeVisible();
    }),
    editorScenario("properties", "content", async (page) => {
      if (await expectNarrowCollapsedRail(page, "Design")) return;
      await openPanel(page, "Design");
      await page.getByRole("tab", { name: "Layers", exact: true }).click();
      const layer = page.locator('[data-layer-index]:has([data-layer-kind="text"])').first();
      await layer.press("Enter", { timeout: 12_000 });
      await page.getByRole("tab", { name: "Design", exact: true }).click();
      const content = page
        .locator(".motion-inspector-surface")
        .getByRole("textbox", { name: "Content", exact: true });
      await expect(content).toBeVisible();
      await expect(content).toHaveValue(/\S/);
    }),
    editorScenario("export", "content", async (page) => {
      await exportDialog(page);
    }),
    ...["Captions", "Platform export"].map((name) =>
      editorScenario(
        `export-${name.toLowerCase().replaceAll(" ", "-")}`,
        "content",
        async (page) => {
          const dialog = await exportDialog(page);
          const tab = dialog.getByRole("tab", { name, exact: true });
          await tab.click();
          await expect(tab).toHaveAttribute("aria-selected", "true");
        },
      ),
    ),
    editorScenario("export-format", "content", async (page) => {
      const dialog = await exportDialog(page);
      const format = dialog.getByRole("combobox", { name: "Format" });
      if (!(await format.isVisible())) {
        await dialog.getByText("Export settings", { exact: true }).click();
      }
      await format.click();
      await expect(page.getByRole("option", { name: "MP4", exact: true })).toBeVisible();
    }),
    editorScenario("layout-menu", "content", menu("Panels and layout")),
    editorScenario("composition-menu", "content", async (page) => {
      if (await expectNarrowCollapsedRail(page, "Compositions")) return;
      await openPanel(page, "Compositions");
    }),
    editorScenario("playback-menu", "content", menu("Playback speed")),
    editorScenario("clip-menu", "content", async (page) => {
      await page.locator(clip).first().click({ button: "right" });
      await expect(page.getByRole("menu").first()).toBeVisible();
    }),
  ];
}
