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
import { openHeaderSettings, productRoot } from "../tests/helpers.ts";
import { createMotionMock } from "./mock-motion-server.ts";
import { motionPaths } from "./motion-api.ts";

const projectId = motionSmoke.mockProjectId;
const legacyOrigin = "https://openmotion.powerformer.net";
const legacy = motionSmoke.baseURL && new URL(motionSmoke.baseURL).origin === legacyOrigin;
const editorPath = `${legacy ? "" : "/motion"}/editor/${projectId}`;
const projectPath = motionPaths.project(projectId);
const savePath = "/text-edits/batch";
const stepPath = "/history/step";
const guardedStepPath = `${stepPath}-guarded`;
const playback = "[data-studio-control=playback]";
const clip = "[data-clip=true]";
const timecode = ".motion-timeline-timecode";
const shellMain = ".od-frame__main";
const editorReadyTimeout = motionSmoke.baseURL ? 60_000 : 15_000;
const saveTimeout = motionSmoke.baseURL ? 20_000 : 8_000;

const test = base.extend<{ editor: Locator }>({
  editor: async ({ page, context, baseURL }, run) => {
    if (!baseURL) throw new Error("Missing smoke origin");
    if (motionSmoke.baseURL && !legacy && !motionSmoke.storageState)
      throw new Error("Set OD_SMOKE_STORAGE_STATE for remote Motion");
    await using server = createMotionMock(projectId, true).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Motion mock did not bind to TCP");
    const upstream = await apiRequest.newContext({ baseURL: `http://127.0.0.1:${address.port}` });
    const origin = new URL(baseURL).origin;
    try {
      if (legacy) {
        await context.route("**/*", async (route) => {
          const request = route.request();
          if (!["GET", "HEAD"].includes(request.method())) return route.abort();
          const url = new URL(request.url());
          if (url.origin !== legacyOrigin || url.pathname !== editorPath) return route.continue();
          const response = await route.fetch({ maxRetries: 2, maxRedirects: 0 });
          // The fixture serves a same-origin preview without an isolated preview lease.
          const body = (await response.text()).replace(
            /<meta\s+name="openmotion-preview-origin"[^>]*>/i,
            "",
          );
          await route.fulfill({ response, body });
          await response.dispose();
        });
      }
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
              connection: "close",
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
      await page.goto(editorPath, { waitUntil: "commit" });
      const root = legacy
        ? page.locator("body")
        : productRoot(page, "motion").and(page.locator(".od-product-root"));
      await expect(root.getByTestId("header-export")).toBeVisible({ timeout: editorReadyTimeout });
      await run(root);
    } finally {
      try {
        await page.close();
        await context.unrouteAll({ behavior: "wait" });
      } finally {
        server.closeAllConnections();
        await upstream.dispose();
      }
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

function expectPath(page: Page) {
  return expect.poll(() => new URL(page.url()).pathname);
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

  const shellScroll = () =>
    page.locator(legacy ? "html" : shellMain).evaluate((main) => [window.scrollY, main.scrollTop]);
  const scrollBefore = await shellScroll();
  await page.keyboard.press("Space");
  await expect(button).toHaveAccessibleName("Pause");
  await expect(clock).not.toHaveText("00:00.00");
  await expectPath(page).toBe(editorPath);
  expect(await shellScroll()).toEqual(scrollBefore);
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
  expect(await shellScroll()).toEqual(scrollBefore);
  await expectPath(page).toBe(editorPath);
});

test("uses the same compact player controls as standalone Motion web", async ({ editor }) => {
  const player = editor.locator(".motion-player-responsive");
  await expect(player.locator(playback)).toBeEnabled();
  await expect(editor.getByRole("button", { name: "Shortcuts and tools" })).toHaveCount(0);
  await expect(editor.getByRole("textbox", { name: "Jump to frame" })).toHaveCount(0);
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
  await expect(option).toBeInViewport({ ratio: 1 });
  await option.click();
  await expect(platform.getByTestId("platform-export-summary")).toContainText(/Up to \d/);
});

function timelineClip(editor: Locator, id: string) {
  return editor.getByRole("button", { name: new RegExp(`^${id}, `) });
}

async function boundsOf(locator: Locator) {
  await expect(locator).toBeVisible();
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Missing bounds for " + locator);
  return bounds;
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
      { timeout: saveTimeout },
    ),
    action(),
  ]);
  expect(new URL(response.url()).pathname).toBe(projectPath + path);
  expect(response.ok()).toBe(true);
  if (path === savePath) {
    const receipt: { committed?: unknown[]; failed?: unknown } = await response.json();
    expect(receipt.failed).toBeUndefined();
    expect(receipt.committed?.length).toBeGreaterThan(0);
  }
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
  await expectPath(page).toBe(editorPath);
});

test("groups and ungroups selected canvas elements from the keyboard", async ({ editor, page }) => {
  await expect(editor.locator(playback)).toBeEnabled();
  const first = timelineClip(editor, "clip");
  const second = timelineClip(editor, "second");
  await first.click();
  await second.click({ modifiers: ["Shift"] });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  const frame = previewFrame(editor).contentFrame();
  const orange = await boundsOf(frame.locator("#clip"));
  const blue = await boundsOf(frame.locator("#second"));
  const selection = editor.locator('[data-dom-edit-selection-box="true"]');
  await expect
    .poll(async () => (await selection.boundingBox())?.width)
    .toBeCloseTo(blue.x + blue.width - orange.x, -1);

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
  // The timeline updates before the preview swaps to the edited iframe.
  await expect(composition.locator("#second")).toBeAttached();
  await expect(composition.locator("#clip")).toHaveCount(0);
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
  const fallback = editor.getByRole("textbox", { name: "Platform export instruction" });
  await expect(fallback).toHaveValue(instruction);
  await fallback.scrollIntoViewIfNeeded();
  await expect(fallback).toBeInViewport({ ratio: 0.99 });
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
  const fallback = editor.getByRole("textbox", { name: "Connection instruction" });
  await expect(fallback).toHaveValue(instruction);
  await fallback.scrollIntoViewIfNeeded();
  await expect(fallback).toBeInViewport({ ratio: 0.99 });
});

for (const axis of ["locked X", "vertical Y"] as const) {
  test(`moves a canvas clip on ${axis} without a coordinate offset and undoes the move`, async ({
    editor,
    page,
  }) => {
    await expect(editor.locator(playback)).toBeEnabled();
    const frame = previewFrame(editor);
    const element = frame.contentFrame().locator("#clip");
    await timelineClip(editor, "clip").click();
    const selection = editor.locator('[data-dom-edit-selection-box="true"]');
    await expect(selection).toHaveCSS("cursor", "move");
    const bounds = await boundsOf(selection);
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    const position = () =>
      element.evaluate((node) => {
        const { left, top } = node.getBoundingClientRect();
        return { left: Math.round(left), top: Math.round(top) };
      });
    const before = await position();
    const locked = axis === "locked X";
    const moved = { left: before.left + (locked ? 40 : 0), top: before.top + (locked ? 0 : 16) };
    const targetX = x + (locked ? bounds.width / 2 : 0);
    const targetY = y + bounds.height / (locked ? 3 : 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await expect(element).toHaveAttribute("data-hf-studio-manual-edit-gesture", /gesture-/);
      if (locked) await page.keyboard.down("Shift");
      await page.keyboard.down("Alt");
      await page.mouse.move(targetX, targetY, { steps: 8 });
      await expect.poll(position).toEqual(moved);
      await editAndWait(page, () => page.mouse.up());
    } finally {
      await page.mouse.up();
      await page.keyboard.up("Alt");
      if (locked) await page.keyboard.up("Shift");
    }
    await expect(element).not.toHaveAttribute("data-hf-studio-manual-edit-gesture");
    await expect(async () => expect(await position()).toEqual(moved)).toPass({
      timeout: editorReadyTimeout,
    });
    await expect(editor.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
    await editAndWait(page, () => page.keyboard.press("ControlOrMeta+z"), guardedStepPath);
    await expect(async () => expect(await position()).toEqual(before)).toPass({
      timeout: editorReadyTimeout,
    });
  });
}

test("shows the clip landing position, saves a timeline move and trims both edges", async ({
  editor,
  page,
}) => {
  await expect(editor.locator(playback)).toBeEnabled();
  const tile = timelineClip(editor, "clip");
  await tile.click();
  const bounds = await boundsOf(tile);
  const second = await boundsOf(timelineClip(editor, "second"));
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  const pixelsPerSecond = bounds.width / 4;
  await page.keyboard.press("n");
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + pixelsPerSecond, y, { steps: 8 });
    const landing = editor.getByTestId("timeline-drag-landing");
    await expect(landing).toBeInViewport({ ratio: 1 });
    const target = await boundsOf(landing);
    expect(target.x).toBeCloseTo(bounds.x + pixelsPerSecond, -1);
    expect(target.y).toBeCloseTo(bounds.y, -1);
    expect(Math.abs(target.y - second.y)).toBeGreaterThan(5);
    await editAndWait(page, () => page.mouse.up());
  } finally {
    await page.mouse.up();
  }
  await expect(tile).toHaveAttribute("data-clip-start", "1");
  await expect(tile).toHaveAttribute("data-clip-end", "5");

  for (const [edge, delta, time] of [
    ["start", pixelsPerSecond, "2"],
    ["end", -pixelsPerSecond, "4"],
  ] as const) {
    await tile.hover();
    const handle = await boundsOf(tile.locator(`[data-trim-edge=${edge}]`));
    const handleX = handle.x + handle.width / 2;
    const handleY = handle.y + handle.height / 2;
    await page.mouse.move(handleX, handleY);
    await page.mouse.down();
    try {
      await page.mouse.move(handleX + delta, handleY, { steps: 8 });
      await editAndWait(page, () => page.mouse.up());
    } finally {
      await page.mouse.up();
    }
    await expect(tile).toHaveAttribute(`data-clip-${edge}`, time);
  }
  await page.reload({ waitUntil: "commit" });
  await expect(tile).toHaveAttribute("data-clip-start", "2", { timeout: editorReadyTimeout });
  await expect(tile).toHaveAttribute("data-clip-end", "4");
});

test("shows the asset landing marker and drops a composition into the preview", async ({
  editor,
  page,
}) => {
  await expect(editor.locator(playback)).toBeEnabled();
  await editor.getByRole("button", { name: "Assets", exact: true }).click();
  const card = editor.getByRole("button", { name: /^smoke: open, drag to timeline/ });
  const tracks = editor.getByRole("treegrid", { name: "Timeline tracks" });
  const bounds = await boundsOf(tracks);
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
  const stage = await boundsOf(editor.getByTestId("preview-zoom-stage"));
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

const shellTest = legacy ? test.skip : test;

async function checkPendingSave(editor: Locator, page: Page, settings: () => Promise<void>) {
  const release = Promise.withResolvers<void>();
  await page.route(edits, async (route) => {
    await release.promise;
    await route.fallback();
  });
  try {
    await timelineClip(editor, "clip").click();
    await Promise.all([
      page.waitForRequest((request) => edits(new URL(request.url())), { timeout: saveTimeout }),
      page.keyboard.press("Delete"),
    ]);
    await expect(editor.getByRole("status", { name: "Saving…" })).toBeVisible();
    await settings();

    const guard = page.getByRole("dialog", { name: "Leave this page?" });
    await expect(guard).toBeVisible({ timeout: 15_000 });
    await expectPath(page).toBe(editorPath);
    await guard.getByRole("button", { name: "Stay", exact: true }).click();
    await expect(guard).toBeHidden();
    await expect(editor).toBeVisible();
    await expectPath(page).toBe(editorPath);

    await settings();
    await editAndWait(page, async () => release.resolve());
    await expectPath(page).toMatch(/^\/settings(?:\/.+)?$/);
    await expect(editor).toHaveCount(0);
  } finally {
    release.resolve();
  }
}

shellTest(
  "stays in the editor on a pending save and leaves for Settings after it saves",
  async ({ editor, page }) => checkPendingSave(editor, page, () => openHeaderSettings(page)),
);

test.describe("Motion sidebar", () => {
  test.skip(
    Boolean(motionSmoke.baseURL) || motionSmoke.compatibility,
    "Local current composition only",
  );
  test.beforeEach(async ({ page }) => {
    await page.route("**" + editorPath, async (route) => {
      const response = await route.fetch();
      const sidebar = {
        frames: ["motion"],
        items: { motionStudio: "/motion", library: "/motion/assets", designStudio: "/design" },
      };
      const body = (await response.text()).replace(
        'id="od-public-registry">{',
        'id="od-public-registry">{"sidebar":' + JSON.stringify(sidebar) + ",",
      );
      await route.fulfill({ response, body });
    });
  });
  test("highlights Motion and follows a product route", async ({ editor, page }) => {
    const side = page.locator(".od-side");
    await expect(side.getByRole("link", { name: "Motion Studio" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(side.getByText("Design Studio")).toHaveCount(0);
    await expect(editor.getByTestId("header-export")).toBeVisible();
    await side.getByRole("link", { name: "Library" }).click();
    await expectPath(page).toBe("/motion/assets");
    await expect(side.getByRole("link", { name: "Library" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
  test("respects the editor leave guard before opening Settings", async ({ editor, page }) => {
    const side = page.locator(".od-side");
    await checkPendingSave(editor, page, async () => {
      await side.getByRole("button", { name: "Account menu" }).click();
      await side.getByRole("link", { name: "Settings", exact: true }).click();
    });
  });
});

shellTest(
  "resumes the same in-progress server export after returning from Settings",
  async ({ editor, page }) => {
    const renderPath = `${projectPath}/render`;
    const progressPath = `${motionPaths.render("smoke-render-1")}/progress`;
    const release = Promise.withResolvers<void>();
    let progressRequests = 0;
    let submissions = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === renderPath)
        submissions += 1;
    });
    await page.route(
      (url) => url.pathname === progressPath,
      async (route) => {
        progressRequests += 1;
        if (progressRequests === 1) {
          await release.promise;
          await route.abort();
        } else {
          await route.fallback();
        }
      },
    );

    try {
      await editor.getByTestId("header-export").click();
      const dialog = editor.getByTestId("export-dialog");
      const [receipt] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === renderPath,
        ),
        dialog.getByTestId("renders-export").click(),
      ]);
      expect(receipt.ok()).toBe(true);
      const { filename }: { filename: string } = await receipt.json();
      await expect.poll(() => progressRequests).toBe(1);
      const download = dialog.getByRole("button", { name: `Download ${filename}`, exact: true });
      await expect(download).toBeHidden();

      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await openHeaderSettings(page);
      await expectPath(page).toMatch(/^\/settings(?:\/.+)?$/);
      await expect(editor).toHaveCount(0);
      release.resolve();

      const [recovered] = await Promise.all([
        page.waitForResponse(
          (response) => new URL(response.url()).pathname === `${projectPath}/renders`,
        ),
        page.goBack({ waitUntil: "commit" }),
      ]);
      expect(recovered.ok()).toBe(true);
      expect((await recovered.json()).renders).toEqual([
        expect.objectContaining({ jobId: "smoke-render-1", filename, status: "rendering" }),
      ]);
      await expectPath(page).toBe(editorPath);
      await editor.getByTestId("header-export").click();
      await expect(download).toBeEnabled();
      expect(progressRequests).toBe(2);
      expect(submissions).toBe(1);
    } finally {
      release.resolve();
    }
  },
);
