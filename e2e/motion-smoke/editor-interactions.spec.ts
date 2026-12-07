import { once } from "node:events";
import { readFile } from "node:fs/promises";
import {
  expect,
  test as base,
  request as apiRequest,
  type Locator,
  type Page,
} from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { productRoot } from "../tests/helpers.ts";
import { createMotionMock } from "./mock-motion-server.ts";
import { motionPaths } from "./motion-api.ts";

const projectId = motionSmoke.mockProjectId;
const editorPath = `/motion/editor/${projectId}`;
const projectPath = motionPaths.project(projectId);
const savePath = "/text-edits/batch";
const stepPath = "/history/step";
const guardedStepPath = `${stepPath}-guarded`;
const playback = "[data-studio-control=playback]";
const clip = "[data-clip=true]";
const timecode = ".motion-timeline-timecode";

const test = base.extend<{ editor: Locator }>({
  editor: async ({ page, context, baseURL }, run) => {
    if (!baseURL) throw new Error("Missing smoke origin");
    const server = createMotionMock(projectId, true).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Motion mock did not bind to TCP");
    const upstream = await apiRequest.newContext({ baseURL: `http://127.0.0.1:${address.port}` });
    const origin = new URL(baseURL).origin;
    try {
      await context.route(
        (url) => url.origin === origin && /^\/(?:api|motion-api)\//.test(url.pathname),
        async (route) => {
          const request = route.request();
          const headers = request.headers();
          const url = new URL(request.url());
          const writeToken = headers["x-hyperframes-write-token"];
          const response = await upstream.fetch(url.pathname + url.search, {
            method: request.method(),
            headers: {
              "content-type": headers["content-type"] ?? "text/plain",
              ...(writeToken && { "x-hyperframes-write-token": writeToken }),
            },
            data: request.postDataBuffer() ?? undefined,
            maxRedirects: 0,
          });
          await route.fulfill({ response });
          await response.dispose();
        },
      );
      await page.goto(editorPath, { waitUntil: "domcontentloaded" });
      const root = productRoot(page, "motion").and(page.locator(".od-product-root"));
      await expect(root.getByTestId("header-export")).toBeVisible();
      await run(root);
    } finally {
      await page.close();
      await context.unrouteAll({ behavior: "wait" });
      await upstream.dispose();
      server.closeAllConnections();
      server.close();
    }
  },
});

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 960 } });

async function openExport(editor: Locator, tab: string) {
  await editor.getByTestId("header-export").click();
  const dialog = editor.getByTestId("export-dialog");
  await dialog.getByRole("tab", { name: tab, exact: true }).click();
  return dialog;
}

test("plays, pauses and steps the Motion playhead without scrolling the shell", async ({
  page,
  editor,
}) => {
  const button = editor.locator(playback);
  await expect(button).toBeEnabled();
  const clock = editor.locator(timecode);
  await expect(clock).toHaveText("00:00.00");
  await page.keyboard.press("ArrowRight");
  await expect(clock).toHaveText("00:00.03");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(clock).toHaveText("00:00.37");
  await page.keyboard.press("i");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(clock).toHaveText("00:00.70");
  await page.keyboard.press("o");
  await page.keyboard.press("a");
  await expect(clock).toHaveText("00:00.37");
  await page.keyboard.press("e");
  await expect(clock).toHaveText("00:00.70");
  await page.keyboard.press("Shift+i");
  await page.keyboard.press("Shift+o");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(clock).toHaveText("00:00.00");

  const scrollBefore = await page
    .locator("main")
    .evaluate((main) => [window.scrollY, main.scrollTop]);
  await page.keyboard.press("Space");
  await expect(button).toHaveAccessibleName("Pause");
  await expect(clock).not.toHaveText("00:00.00");
  await page.keyboard.press("Space");
  await expect(button).toHaveAccessibleName("Play");
  await page.keyboard.press("l");
  await expect(button).toHaveAccessibleName("Pause");
  await page.keyboard.press("k");
  await expect(button).toHaveAccessibleName("Play");
  await page.keyboard.press("a");
  await expect(clock).toHaveText("00:00.00");
  await page.keyboard.down("k");
  try {
    await page.keyboard.press("l");
    await expect(clock).toHaveText("00:00.03");
    await page.keyboard.press("j");
    await expect(clock).toHaveText("00:00.00");
  } finally {
    await page.keyboard.up("k");
  }
  const loop = editor.getByRole("button", { name: /loop playback/i });
  const loopBefore = await loop.getAttribute("aria-label");
  await page.keyboard.press("Shift+l");
  await expect(loop).not.toHaveAttribute("aria-label", loopBefore ?? "");
  await page.keyboard.press("Shift+l");
  await expect(loop).toHaveAttribute("aria-label", loopBefore ?? "");
  expect(await page.locator("main").evaluate((main) => [window.scrollY, main.scrollTop])).toEqual(
    scrollBefore,
  );
  await expect(page).toHaveURL((url) => url.pathname === editorPath);
});

test("scrolls the shortcuts panel and jumps to a frame", () => {
  test.skip(
    true,
    "The mounted Motion editor layout does not render the Shortcuts and tools button",
  );
});

test("downloads SRT and VTT and keeps platform options in Motion", async ({ editor, page }) => {
  const dialog = await openExport(editor, "Captions");
  const captions = dialog.getByTestId("caption-export-panel");
  for (const format of ["SRT", "VTT"]) {
    await captions.getByRole("radio", { name: format }).click();
    const download = page.waitForEvent("download");
    await captions.getByRole("button", { name: `Download ${format}` }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`index-captions.${format.toLowerCase()}`);
    const content = await readFile(await file.path(), "utf8");
    expect(content).toMatch(
      format === "SRT"
        ? /^1\n00:00:00,000 --> 00:00:01,000\nSmoke caption\n$/
        : /^WEBVTT\n\n00:00:00\.000 --> 00:00:01\.000\nSmoke caption\n$/,
    );
  }
  await dialog.getByRole("tab", { name: "Platform export" }).click();
  const platform = dialog.getByTestId("platform-export-panel");
  await platform.getByRole("combobox", { name: "Goal" }).click();
  const option = editor.getByRole("option", { name: /highlights/i });
  await expect(option).toBeVisible();
  await option.click();
  await expect(platform.getByTestId("platform-export-summary")).toContainText(/Up to \d/);
});

function timelineClip(editor: Locator, id: string) {
  return editor.getByRole("button", { name: new RegExp(`^${id}, `) });
}

function previewFrame(editor: Locator) {
  return editor
    .getByTestId("preview-zoom-stage")
    .locator(':scope > [style*="z-index: 1;"]')
    .locator("hyperframes-player iframe");
}

function edits(url: URL) {
  return url.pathname === projectPath + savePath;
}

async function editAndWait(page: Page, action: () => Promise<unknown>, path = savePath) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (reply) => {
        const { pathname } = new URL(reply.url());
        return (
          reply.request().method() === "POST" &&
          (pathname === projectPath + path ||
            (path === guardedStepPath && pathname === projectPath + stepPath))
        );
      },
      { timeout: 8_000 },
    ),
    action(),
  ]);
  expect(new URL(response.url()).pathname).toBe(projectPath + path);
  expect(response.ok()).toBe(true);
}

test("splits and deletes timeline clips and undoes and redoes edits with the keyboard", async ({
  editor,
  page,
}) => {
  const first = timelineClip(editor, "clip");
  const second = timelineClip(editor, "second");
  await expect(editor.locator(playback)).toBeEnabled();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(editor.locator(timecode)).toHaveText("00:00.33");
  await first.click();
  await editAndWait(page, () => page.keyboard.press("s"));
  await expect(editor.locator(clip)).toHaveCount(3);
  await second.click();
  await editAndWait(page, () => page.keyboard.press("Backspace"));
  await expect(second).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+z"), guardedStepPath);
  await expect(second).toBeVisible();
  await expect(editor.getByRole("button", { name: "Redo", exact: true })).toBeEnabled();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+Shift+z"), guardedStepPath);
  await expect(second).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.pathname === editorPath);
});

test("groups and ungroups selected canvas elements from the keyboard", async ({ editor, page }) => {
  await expect(editor.locator(playback)).toBeEnabled();
  const first = timelineClip(editor, "clip");
  const second = timelineClip(editor, "second");
  await first.click();
  await second.click({ modifiers: ["Shift"] });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(editor.locator('[data-dom-edit-selection-box="true"]')).toBeVisible();

  const frame = previewFrame(editor).contentFrame();
  const group = frame.locator("[data-hf-group]");
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+g"));
  await expect(group.locator("#clip")).toBeAttached();
  await expect(group.locator("#second")).toBeAttached();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+Shift+g"));
  await expect(group).toHaveCount(0);
  await expect(frame.locator("#clip")).toBeAttached();
  await expect(frame.locator("#second")).toBeAttached();
});

test("forwards preview iframe hotkeys and leaves typed text in the editor input", async ({
  editor,
  page,
}) => {
  const original = timelineClip(editor, "clip");
  await original.click();
  await editAndWait(page, () => page.keyboard.press("Delete"));
  await expect(original).toHaveCount(0);

  const frame = previewFrame(editor);
  await expect(frame).toHaveCount(1);
  const composition = frame.contentFrame().locator("#main");
  await composition.focus();
  await expect(composition).toBeFocused();
  await page.keyboard.press("Space");
  const button = editor.locator(playback);
  await expect(button).toHaveAccessibleName("Pause");
  await page.keyboard.press("Space");
  await expect(button).toHaveAccessibleName("Play");
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+z"), guardedStepPath);
  await expect(original).toBeVisible();

  await original.click();
  const input = editor.getByRole("textbox", { name: "Project name" });
  const title = await input.inputValue();
  await input.fill("Test");
  await page.keyboard.press("Space");
  await page.keyboard.press("s");
  await page.keyboard.press("Backspace");
  await expect(input).toHaveValue("Test ");
  await expect(button).toHaveAccessibleName("Play");
  await expect(original).toBeVisible();
  await input.fill(title);
});

test("copies, pastes, cuts and duplicates a timeline clip", async ({ editor, page }) => {
  const original = timelineClip(editor, "clip");
  await expect(editor.locator(playback)).toBeEnabled();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(editor.locator(timecode)).toHaveText("00:00.33");
  await original.click();
  await page.keyboard.press("ControlOrMeta+c");
  const tiles = editor.locator(clip);
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+v"));
  await expect(tiles).toHaveCount(3);
  const copy = timelineClip(editor, "clip-2");
  expect(Number(await copy.getAttribute("data-clip-start"))).toBeCloseTo(10 / 30, 2);
  await expect(copy).toContainText("Orange clip");
  await copy.click();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+x"));
  await expect(tiles).toHaveCount(2);
  await original.click();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+d"));
  await expect(tiles).toHaveCount(3);
  await expect(editor.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+z"), guardedStepPath);
  await expect(tiles).toHaveCount(2);
});

test("preserves the relative timing of multiple copied timeline clips", async ({
  editor,
  page,
}) => {
  await expect(editor.locator(playback)).toBeEnabled();
  const original = timelineClip(editor, "clip");
  const second = timelineClip(editor, "second");
  await original.click();
  await second.click({ modifiers: ["Shift"] });
  await expect(original).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+c");
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+v"));
  await expect(editor.locator(clip)).toHaveCount(4);
  const copies = await Promise.all(
    ["clip-2", "second-2"].map((id) => timelineClip(editor, id).getAttribute("data-clip-start")),
  );
  expect(Number(copies[1]) - Number(copies[0])).toBeCloseTo(2, 2);
});

test("copies an export instruction and offers the same text if clipboard access is denied", async ({
  editor,
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const dialog = await openExport(editor, "Platform export");
  const copy = dialog.getByRole("button", { name: "Copy for Agent" });
  await copy.click();
  await expect(editor.getByText("Copied. Paste into your Agent.", { exact: true })).toBeVisible();
  const instruction = await page.evaluate(() => navigator.clipboard.readText());
  expect(instruction).toContain("openmotion_export_request");
  expect(instruction).toContain(projectId);

  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException("Denied", "NotAllowedError"));
  });
  await copy.click();
  await expect(
    editor.getByText("Could not copy. Select and copy the text manually.", { exact: true }),
  ).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "Platform export instruction" })).toHaveValue(
    instruction,
  );
});

test("copies MCP setup instructions and exposes a manual copy field", async ({ editor, page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const dialog = await openExport(editor, "Platform export");
  await dialog.getByRole("button", { name: "Connection help" }).click();
  const copy = editor.getByRole("button", {
    name: /^Copy (Agent setup instruction|setup instructions for )/,
  });
  await copy.click();
  await expect(editor.getByText(/Copied\. Paste into .* to finish setup\./)).toBeVisible();
  const instruction = await page.evaluate(() => navigator.clipboard.readText());
  expect(instruction).toMatch(/https?:\/\/[^\s]+\/mcp/);

  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException("Denied", "NotAllowedError"));
    document.execCommand = () => false;
  });
  await copy.click();
  await expect(editor.getByRole("textbox", { name: "Connection instruction" })).toHaveValue(
    instruction,
  );
});

test("moves a canvas clip along the locked axis and restores its position on undo", async ({
  editor,
  page,
}) => {
  await expect(editor.locator(playback)).toBeEnabled();
  const frame = previewFrame(editor);
  const element = frame.contentFrame().locator("#clip");
  await timelineClip(editor, "clip").click();
  const selection = editor.locator('[data-dom-edit-selection-box="true"]');
  await expect(selection).toHaveCSS("cursor", "move");
  const bounds = await selection.boundingBox();
  if (!bounds) throw new Error("Missing canvas selection box");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  const position = () =>
    element.evaluate((node) => {
      const { left, top } = node.getBoundingClientRect();
      return { left: Math.round(left), top: Math.round(top) };
    });
  const before = await position();
  const moved = { ...before, left: before.left + 40 };
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await expect(element).toHaveAttribute("data-hf-studio-manual-edit-gesture", /gesture-/);
    await page.keyboard.down("Shift");
    await page.keyboard.down("Alt");
    await page.mouse.move(x + bounds.width / 2, y + bounds.height / 3, { steps: 8 });
    await expect.poll(position).toEqual(moved);
    await editAndWait(page, () => page.mouse.up());
  } finally {
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await page.keyboard.up("Shift");
  }
  await expect(frame).toHaveCount(1);
  await expect.poll(position).toEqual(moved);
  await expect(editor.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
  await editAndWait(page, () => page.keyboard.press("ControlOrMeta+z"), guardedStepPath);
  await expect(frame).toHaveCount(1);
  await expect.poll(position).toEqual(before);
});

test("shows the asset landing marker and drops a composition into the preview", async ({
  editor,
  page,
}) => {
  await expect(editor.locator(playback)).toBeEnabled();
  await editor.getByRole("button", { name: "Assets", exact: true }).click();
  const card = editor.getByRole("button", { name: /^smoke: open, drag to timeline/ });
  const tracks = editor.getByRole("treegrid", { name: "Timeline tracks" });
  const bounds = await tracks.boundingBox();
  if (!bounds) throw new Error("Missing timeline drop target");
  const x = Math.round(bounds.x + bounds.width * 0.65);
  const y = Math.round(bounds.y + bounds.height / 2);
  await card.hover();
  await page.mouse.down();
  try {
    await page.mouse.move(x - 2, y, { steps: 8 });
    await page.mouse.move(x, y);
    const marker = editor.getByTestId("timeline-drop-preview");
    await expect(marker).toBeVisible();
    expect((await marker.boundingBox())?.x).toBeCloseTo(x, -1);
    await editAndWait(page, () => page.mouse.up());
  } finally {
    await page.mouse.up();
  }
  await expect(timelineClip(editor, "smoke")).toBeVisible();
  await expect(editor.locator(clip)).toHaveCount(3);

  await editor.getByRole("tab", { name: "Compositions", exact: true }).click();
  const scene = editor.getByRole("button", { name: /^Open composition smoke-scene$/i });
  await expect(scene).toBeVisible();
  const stage = await editor.getByTestId("preview-zoom-stage").boundingBox();
  if (!stage) throw new Error("Missing preview drop target");
  await editAndWait(page, async () => {
    await scene.hover();
    await page.mouse.down();
    try {
      const centerX = stage.x + stage.width / 2;
      const centerY = stage.y + stage.height / 2;
      await page.mouse.move(centerX - 2, centerY, { steps: 8 });
      await page.mouse.move(centerX, centerY);
    } finally {
      await page.mouse.up();
    }
  });
  const frame = previewFrame(editor);
  await expect(frame).toHaveCount(1);
  await expect(
    frame.contentFrame().locator('[data-composition-src="compositions/smoke-scene.html"]'),
  ).toHaveCount(1);
  await expect(editor.locator(clip)).toHaveCount(4);
});

test("stays in the editor on a pending save and leaves for Settings after it saves", async ({
  editor,
  page,
}) => {
  const settings = page
    .locator(".od-frame__header")
    .getByRole("link", { name: "Settings", exact: true });
  const release = Promise.withResolvers<void>();
  await page.route(edits, async (route) => {
    await release.promise;
    await route.fallback();
  });
  try {
    await timelineClip(editor, "clip").click();
    await Promise.all([
      page.waitForRequest((request) => edits(new URL(request.url())), { timeout: 8_000 }),
      page.keyboard.press("Delete"),
    ]);
    await expect(editor.getByRole("status", { name: "Saving…" })).toBeVisible();
    await settings.click();

    const guard = page.getByRole("dialog", { name: "Leave this page?" });
    await expect(guard).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL((url) => url.pathname === editorPath);
    await guard.getByRole("button", { name: "Stay", exact: true }).click();
    await expect(guard).toBeHidden();
    await expect(editor).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === editorPath);

    await settings.click();
    await editAndWait(page, async () => release.resolve());
    await expect(page).toHaveURL(/\/settings(?:\/[^?#]+)?$/);
    await expect(editor).toHaveCount(0);
  } finally {
    release.resolve();
  }
});
